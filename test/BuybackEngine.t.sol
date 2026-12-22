// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Base} from "./Base.t.sol";
import {BuybackEngine} from "../src/BuybackEngine.sol";
import {Treasury} from "../src/Treasury.sol";
import {Vault} from "../src/Vault.sol";
import {MockNFT} from "./mocks/MockNFT.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

contract BuybackEngineTest is Base {
    function setUp() public override {
        super.setUp();
        // bid starts at 10 ETH, +10% a day, capped at 15 ETH, drops 5% after a fill
        vm.prank(gov);
        engine.configureBid(address(nft), 10 ether, 15 ether, 1_000, 500, true);
        treasury.deposit{value: 100 ether}(address(nft));
        _climbToBase(address(nft));
    }

    /// A fresh collection with 100 ETH and its bid standing at `base`, for tests that need other prices
    /// than `setUp`.
    function _openAnother(uint128 base, uint128 cap, uint16 growth, uint16 stepDown) internal {
        nft = new MockNFT();
        vm.prank(gov);
        engine.configureBid(address(nft), base, cap, growth, stepDown, true);
        treasury.deposit{value: 100 ether}(address(nft));
        _climbToBase(address(nft));
    }

    function test_bid_risesLinearlyAndCaps() public {
        assertEq(engine.currentBid(address(nft)), 10 ether);
        skip(1 days);
        assertEq(engine.currentBid(address(nft)), 11 ether);
        skip(12 hours);
        assertEq(engine.currentBid(address(nft)), 11.5 ether);
        skip(30 days);
        assertEq(engine.currentBid(address(nft)), 15 ether);
    }

    function test_sell_paysSellerLocksNftAndStepsBidDown() public {
        skip(2 days); // bid is 12 ETH
        _mintApproved(alice, 1, address(engine));
        uint256 before = alice.balance;
        vm.prank(alice);
        uint256 vaultId = engine.sell(address(nft), 1, 12 ether);

        assertEq(alice.balance - before, 12 ether);
        assertEq(nft.ownerOf(1), address(vault));
        assertEq(treasury.budgetOf(address(nft)), 88 ether);
        assertEq(engine.currentBid(address(nft)), 11.4 ether);
        assertEq(salesOracle.saleCount(address(nft)), 1);

        (
            address collection,
            uint256 tokenId,
            uint128 price,
            uint40 acquiredAt,
            uint40 lockedUntil,,
            Vault.Status status
        ) = vault.holdings(vaultId);
        assertEq(collection, address(nft));
        assertEq(tokenId, 1);
        assertEq(price, 12 ether);
        assertEq(acquiredAt, block.timestamp);
        assertEq(lockedUntil, block.timestamp + 90 days);
        assertEq(uint8(status), uint8(Vault.Status.Locked));
    }

    function test_sell_revertsBelowMinPrice() public {
        _mintApproved(alice, 1, address(engine));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(BuybackEngine.BidBelowMinimum.selector, 10 ether, 11 ether));
        engine.sell(address(nft), 1, 11 ether);
    }

    /// The bid is never more than the budget can pay: a thin budget lowers the bid instead of
    /// leaving an unpayable one standing.
    function test_bid_isLimitedByTheBudget() public {
        _openAnother(150 ether, 200 ether, 0, 1_000);
        assertEq(engine.curvePrice(address(nft)), 150 ether);
        assertEq(engine.currentBid(address(nft)), 100 ether);

        _mintApproved(alice, 1, address(engine));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(BuybackEngine.BidBelowMinimum.selector, 100 ether, 150 ether));
        engine.sell(address(nft), 1, 150 ether);

        uint256 before = alice.balance;
        vm.prank(alice);
        engine.sell(address(nft), 1, 100 ether);
        assertEq(alice.balance - before, 100 ether);
        assertEq(treasury.budgetOf(address(nft)), 0);
        // the bid goes on one step below this sale, and the base comes down by at most three steps before
        // the usual one: the anchor is max(100, 150 less 30%) = 105 ETH, and the new base 10% below it
        assertEq(engine.curvePrice(address(nft)), 90 ether);
        (uint128 base,,,,,,) = engine.bids(address(nft));
        assertEq(base, 94.5 ether);

        _mintApproved(alice, 2, address(engine));
        vm.prank(alice);
        vm.expectRevert(BuybackEngine.NothingToBid.selector);
        engine.sell(address(nft), 2, 0);
        assertFalse(engine.isFillable(address(nft)));
    }

    /// While the budget is what limits the bid, the climb does not count. Money that arrives late or in a
    /// lump finds the bid where it was, and it climbs from there in the open.
    function test_aLumpOfMoneyDoesNotRaiseTheBid() public {
        _openAnother(150 ether, 300 ether, 1_000, 500);
        skip(5 days); // the climb has drifted to 225 ETH while the budget is 100
        assertEq(engine.curvePrice(address(nft)), 225 ether);
        assertEq(engine.currentBid(address(nft)), 100 ether);

        treasury.deposit{value: 400 ether}(address(nft)); // a lump arrives
        assertEq(engine.currentBid(address(nft)), 100 ether);
        skip(3 hours); // up to the base it doubles in six hours
        assertEq(engine.currentBid(address(nft)), 150 ether);
        skip(1 days); // from there on it climbs by a tenth of the base a day
        assertEq(engine.currentBid(address(nft)), 165 ether);
        treasury.deposit{value: 1 ether}(address(nft));
        assertEq(engine.currentBid(address(nft)), 165 ether);
    }

    /// A deposit never lowers the bid either: when the bid was the budget, the climb goes on from there.
    function test_curveRestartsFromTheOldBudgetWhenThatIsAboveTheBase() public {
        _openAnother(80 ether, 300 ether, 1_000, 500);
        skip(5 days); // curve at 120 ETH, budget 100: the bid is 100
        assertEq(engine.currentBid(address(nft)), 100 ether);
        treasury.deposit{value: 1}(address(nft));
        assertEq(engine.curvePrice(address(nft)), 100 ether);
        assertEq(engine.currentBid(address(nft)), 100 ether);
    }

    /// Nothing is bought for less than a ten-thousandth of an ETH, however empty the budget.
    function test_noSaleBelowTheSmallestPrice() public {
        _openAnother(100 ether, 200 ether, 0, 0);
        _mintApproved(alice, 1, address(engine));
        _mintApproved(alice, 2, address(engine));
        treasury.deposit{value: 0.0001 ether - 1}(address(nft)); // what one sale will leave
        vm.startPrank(alice);
        engine.sell(address(nft), 1, 0);
        assertEq(engine.currentBid(address(nft)), 0.0001 ether - 1);
        assertFalse(engine.isFillable(address(nft)));
        vm.expectRevert(BuybackEngine.NothingToBid.selector);
        engine.sell(address(nft), 2, 0);
        vm.stopPrank();
        treasury.deposit{value: 1}(address(nft));
        assertTrue(engine.isFillable(address(nft)));
        vm.prank(alice);
        engine.sell(address(nft), 2, 0.0001 ether);
        assertEq(treasury.budgetOf(address(nft)), 0);
    }

    /// In a market that has fallen, budget-limited sales pull the base down with them, a few steps at a
    /// time, so a later lump of money does not climb fast to the old price.
    function test_baseFollowsAFallingMarket() public {
        _openAnother(100 ether, 200 ether, 1_000, 1_500);
        // the market is now 40 ETH and the budget arrives 40 ETH at a time
        vm.prank(address(engine));
        treasury.spend(address(nft), 60 ether, payable(address(0xdead)));
        for (uint256 id = 1; id <= 2; ++id) {
            assertEq(engine.currentBid(address(nft)), 40 ether);
            _mintApproved(alice, id, address(engine));
            vm.prank(alice);
            engine.sell(address(nft), id, 40 ether);
            treasury.deposit{value: 40 ether}(address(nft));
            skip(5 days); // back up from the bottom, limited by the 40 ETH there is
        }
        // two sales at 40 have brought the base from 100 to 34 ETH, and the bid climbs slowly again
        (uint128 base,,,,,,) = engine.bids(address(nft));
        assertEq(base, 34 ether);
        assertLt(engine.currentBid(address(nft)), 36 ether);
    }

    function test_onBudgetIncrease_onlyTreasury() public {
        vm.prank(alice);
        vm.expectRevert(BuybackEngine.NotTreasury.selector);
        engine.onBudgetIncrease(address(nft), 0);
    }

    function test_guardianCanOnlyLowerOrPause() public {
        address guardian = makeAddr("guardian");
        vm.prank(gov);
        engine.setGuardian(guardian);

        vm.startPrank(guardian);
        engine.lowerBid(address(nft), 11 ether, 16 ether); // higher than what stands: nothing goes up
        _expectTerms(10 ether, 15 ether, true);
        assertEq(engine.currentBid(address(nft)), 10 ether);
        engine.lowerBid(address(nft), 6 ether, 8 ether);
        _expectTerms(6 ether, 8 ether, true);
        assertEq(engine.currentBid(address(nft)), 0.0001 ether); // and up again from there
        skip(5 days);
        assertGe(engine.currentBid(address(nft)), 6 ether);

        engine.pauseBid(address(nft));
        assertEq(engine.currentBid(address(nft)), 0);
        engine.lowerBid(address(nft), 6 ether, 7 ether); // may still lower, not reopen
        _expectTerms(6 ether, 7 ether, false);
        engine.pauseBid(address(nft)); // twice is no error

        vm.expectRevert(BuybackEngine.InvalidConfig.selector);
        engine.lowerBid(address(nft), 0.0001 ether - 1, 1 ether);
        vm.expectRevert(BuybackEngine.InvalidConfig.selector);
        engine.lowerBid(address(nft), 2 ether, 1 ether);
        vm.expectRevert(BuybackEngine.InactiveCollection.selector); // there is no such bid
        engine.lowerBid(address(treasury), 1 ether, 1 ether);
        vm.expectRevert(BuybackEngine.InactiveCollection.selector);
        engine.pauseBid(address(treasury));
        vm.stopPrank();

        vm.startPrank(alice);
        vm.expectRevert(BuybackEngine.NotGuardian.selector);
        engine.lowerBid(address(nft), 1 ether, 1 ether);
        vm.expectRevert(BuybackEngine.NotGuardian.selector);
        engine.pauseBid(address(nft));
        vm.stopPrank();
    }

    function _expectTerms(uint256 base, uint256 cap, bool active) private view {
        (uint128 base_, uint128 cap_,,,,, bool active_) = engine.bids(address(nft));
        assertEq(base_, base);
        assertEq(cap_, cap);
        assertEq(active_, active);
    }

    function test_sell_revertsForInactiveCollection() public {
        vm.prank(gov);
        engine.configureBid(address(nft), 10 ether, 15 ether, 1_000, 500, false);
        assertEq(engine.currentBid(address(nft)), 0);
        _mintApproved(alice, 1, address(engine));
        vm.prank(alice);
        vm.expectRevert(BuybackEngine.InactiveCollection.selector);
        engine.sell(address(nft), 1, 0);
    }

    function test_budgetsAreIsolatedPerCollection() public {
        address other = makeAddr("otherCollection");
        treasury.deposit{value: 5 ether}(other);
        _openAnother(101 ether, 200 ether, 0, 0);
        // the other collection's 5 ETH does not raise this collection's bid
        assertEq(engine.currentBid(address(nft)), 100 ether);
        _mintApproved(alice, 1, address(engine));
        vm.prank(alice);
        engine.sell(address(nft), 1, 0);
        assertEq(treasury.budgetOf(other), 5 ether);
    }

    function test_configure_validationAndAccess() public {
        vm.startPrank(gov);
        vm.expectRevert(BuybackEngine.InvalidConfig.selector);
        engine.configureBid(address(nft), 0.0001 ether - 1, 1 ether, 0, 0, true); // base too small
        vm.expectRevert(BuybackEngine.InvalidConfig.selector);
        engine.configureBid(address(nft), 2 ether, 1 ether, 0, 0, true); // base above the cap
        vm.expectRevert(BuybackEngine.InvalidConfig.selector);
        engine.configureBid(address(nft), 1 ether, 1 ether, 0, 5_001, true); // drops too far
        vm.expectRevert(BuybackEngine.InvalidConfig.selector);
        engine.configureBid(address(nft), 1 ether, 1 ether, 5_001, 0, true); // climbs too fast
        engine.configureBid(address(nft), 0.0001 ether, 0.0001 ether, 5_000, 5_000, true);
        vm.stopPrank();

        vm.prank(alice);
        vm.expectRevert(BuybackEngine.NotSteward.selector);
        engine.configureBid(address(nft), 1 ether, 1 ether, 0, 0, true);
    }

    function test_treasury_oneBudgetNeverPaysForAnother() public {
        uint256 budget = treasury.budgetOf(address(nft));
        treasury.deposit{value: 100 ether}(makeAddr("another collection"));
        // the engine never asks for more than the budget, and the Treasury does not rely on that
        vm.prank(address(engine));
        vm.expectRevert(abi.encodeWithSelector(Treasury.InsufficientBudget.selector, budget, budget + 1));
        treasury.spend(address(nft), budget + 1, payable(alice));
    }

    function test_treasury_onlyEngineSpends() public {
        vm.prank(alice);
        vm.expectRevert(Treasury.NotSpender.selector);
        treasury.spend(address(nft), 1 ether, payable(alice));
    }

    function test_treasury_unallocatedNeedsOwnerAllocation() public {
        (bool ok,) = address(treasury).call{value: 3 ether}("");
        assertTrue(ok);
        assertEq(treasury.unallocated(), 3 ether);

        vm.prank(gov);
        vm.expectRevert(abi.encodeWithSelector(Treasury.InsufficientBudget.selector, 3 ether, 4 ether));
        treasury.allocate(address(nft), 4 ether);

        vm.prank(gov);
        treasury.allocate(address(nft), 3 ether);
        assertEq(treasury.unallocated(), 0);
        assertEq(treasury.budgetOf(address(nft)), 103 ether);
    }

    /// The bid never exceeds the cap and never falls while nobody sells.
    function testFuzz_bid_boundedAndMonotonic(uint128 base, uint128 cap, uint16 growth, uint32 t1, uint32 t2)
        public
    {
        base = uint128(bound(base, 0.0001 ether, 1_000 ether));
        cap = uint128(bound(cap, base, 2_000 ether));
        growth = uint16(bound(growth, 0, engine.MAX_GROWTH_BPS_PER_DAY()));
        vm.deal(address(this), 3_100 ether);
        vm.prank(gov);
        engine.configureBid(address(treasury), base, cap, growth, 500, true); // any address will do
        treasury.deposit{value: 3_000 ether}(address(treasury)); // ample, so the climb is what is measured
        assertEq(engine.currentBid(address(treasury)), 0.0001 ether);

        skip(t1);
        uint256 first = engine.currentBid(address(treasury));
        skip(t2);
        uint256 second = engine.currentBid(address(treasury));

        assertGe(first, 0.0001 ether);
        assertGe(second, first);
        assertLe(second, cap);
    }

    /// A fill pays exactly the quoted bid out of the collection's budget, and nothing else moves.
    function testFuzz_sell_accounting(uint32 wait, uint16 stepDown) public {
        stepDown = uint16(bound(stepDown, 0, 5_000));
        _openAnother(10 ether, 15 ether, 1_000, stepDown);
        skip(wait);

        uint256 bid = engine.currentBid(address(nft));
        _mintApproved(alice, 1, address(engine));
        uint256 before = alice.balance;
        vm.prank(alice);
        engine.sell(address(nft), 1, bid);

        assertEq(alice.balance - before, bid);
        assertEq(treasury.budgetOf(address(nft)), 100 ether - bid);
        assertEq(address(treasury).balance, 200 ether - bid); // the collection from setUp has the rest
        assertEq(address(engine).balance, 0);
        assertEq(engine.currentBid(address(nft)), bid * (10_000 - stepDown) / 10_000);
    }
}
