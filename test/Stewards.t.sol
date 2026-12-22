// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Base} from "./Base.t.sol";
import {BuybackEngine} from "../src/BuybackEngine.sol";
import {Treasury} from "../src/Treasury.sol";
import {Vault} from "../src/Vault.sol";
import {VaultRaffle} from "../src/VaultRaffle.sol";
import {IVaultRaffle, IRandomnessProvider} from "../src/interfaces/IFloorGuard.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {MockRestrictedNFT} from "./mocks/MockRestrictedNFT.sol";

/// @dev Claims to have received tokens it never had, to try to reach other people's budgets.
contract LyingCollection {
    address public owner;

    constructor(address owner_) {
        owner = owner_;
    }

    function pretend(address engine, address from, uint256 minPrice) external {
        IERC721Receiver(engine).onERC721Received(address(this), from, 1, abi.encode(minPrice));
    }

    function transferFrom(address, address, uint256) external {}

    function ownerOf(uint256) external view returns (address) {
        return BuybackEngine(msg.sender).owner() == address(0) ? address(0) : msg.sender;
    }
}

contract OddOwners {
    uint256 public mode;

    function set(uint256 mode_) external {
        mode = mode_;
    }

    fallback() external {
        if (mode == 0) revert();
        if (mode == 1) {
            while (true) {} // burns everything it is given
        }
        if (mode == 2) {
            assembly {
                mstore(0, not(0)) // not an address
                return(0, 32)
            }
        }
        if (mode == 3) {
            assembly {
                return(0, 64)
            }
        }
    }
}

/// @notice Who can do what since projects run their own bids and nobody can redirect money or NFTs.
contract StewardsTest is Base {
    MockRestrictedNFT internal art;
    address internal team = makeAddr("team");

    function setUp() public override {
        super.setUp();
        art = new MockRestrictedNFT(team);
    }

    function _open(uint128 base, uint128 cap) internal {
        vm.prank(team);
        engine.configureBid(address(art), base, cap, 1_000, 1_500, true);
    }

    // ---------------------------------------------------------------- self-service

    /// The owner of an NFT contract opens and runs its bid without asking anyone.
    function test_theCollectionOwnerOpensItsOwnBid() public {
        assertTrue(engine.isSteward(address(art), team));
        assertFalse(engine.isSteward(address(art), alice));
        _open(1 ether, 3 ether);
        treasury.deposit{value: 10 ether}(address(art));
        assertEq(engine.currentBid(address(art)), 1 ether);

        vm.startPrank(team);
        engine.setMinBid(address(art), 5_000);
        engine.setFillCooldown(address(art), 1 hours);
        vault.setMinReserve(address(art), 2 ether);
        vm.stopPrank();
        assertEq(engine.minBidOf(address(art)), 0.5 ether);
        assertEq(vault.minReserveOf(address(art)), 2 ether);
    }

    function test_strangersCannotRunABid() public {
        vm.startPrank(alice);
        vm.expectRevert(BuybackEngine.NotSteward.selector);
        engine.configureBid(address(art), 1 ether, 1 ether, 0, 0, true);
        vm.expectRevert(BuybackEngine.NotSteward.selector);
        engine.setMinBid(address(art), 0);
        vm.expectRevert(BuybackEngine.NotSteward.selector);
        engine.setFillCooldown(address(art), 1);
        vm.expectRevert(Vault.NotSteward.selector);
        vault.setMinReserve(address(art), 1);
        vm.expectRevert();
        engine.appointSteward(address(art), alice);
        vm.stopPrank();
    }

    /// Stewardship follows the NFT contract: a new owner has it, the old one loses it.
    function test_stewardshipFollowsTheContractsOwner() public {
        _open(1 ether, 3 ether);
        vm.prank(team);
        art.transferOwnership(bob);
        assertFalse(engine.isSteward(address(art), team));
        vm.prank(bob);
        engine.configureBid(address(art), 0.5 ether, 3 ether, 1_000, 1_500, true);
        vm.prank(bob);
        art.renounceOwnership();
        assertFalse(engine.isSteward(address(art), bob));
        assertFalse(engine.isSteward(address(art), address(0)));
    }

    /// For a contract without a usable owner the protocol owner names a steward. It adds one; it never
    /// takes the collection away from its own owner.
    function test_appointedStewardStandsNextToTheOwner() public {
        vm.prank(gov);
        engine.appointSteward(address(art), carol);
        assertTrue(engine.isSteward(address(art), carol));
        assertTrue(engine.isSteward(address(art), team));
        vm.prank(carol);
        engine.configureBid(address(art), 1 ether, 3 ether, 1_000, 1_500, true);
        vm.prank(gov);
        engine.appointSteward(address(art), address(0));
        assertFalse(engine.isSteward(address(art), carol));
        assertFalse(engine.isSteward(address(art), address(0)));
    }

    function test_oddOwnerFunctionsGiveNobodyRights() public {
        OddOwners odd = new OddOwners();
        for (uint256 mode; mode < 4; ++mode) {
            odd.set(mode);
            assertEq(engine.collectionOwner(address(odd)), address(0));
            assertFalse(engine.isSteward(address(odd), address(0)));
        }
        assertEq(engine.collectionOwner(address(0xdead)), address(0)); // no code at all
    }

    // ---------------------------------------------------------------- no jumps

    /// The rule that protects everyone's money from whoever runs the bid: once open, a bid only climbs.
    function test_nobodyCanMakeAnOpenBidJump() public {
        _open(1 ether, 3 ether);
        treasury.deposit{value: 100 ether}(address(art));
        skip(1 days); // the bid has climbed to 1.1 ETH

        address[2] memory who = [team, gov];
        for (uint256 i; i < 2; ++i) {
            vm.startPrank(who[i]);
            vm.expectRevert(abi.encodeWithSelector(BuybackEngine.BidCannotJump.selector, 1.1 ether));
            engine.configureBid(address(art), 1.1 ether + 1, 100 ether, 1_000, 1_500, true);
            vm.stopPrank();
        }
        // up to where it stands is fine, and so is a higher cap: the bid still has to climb there
        vm.prank(team);
        engine.configureBid(address(art), 1.1 ether, 100 ether, 10_000, 1_500, true);
        assertEq(engine.currentBid(address(art)), 1.1 ether);
        skip(1 days);
        assertEq(engine.currentBid(address(art)), 2.2 ether); // the fastest it can go: double in a day
    }

    /// A new climbing speed counts from now, not for the time that has already passed.
    function test_changingTheSpeedIsNotRetroactive() public {
        _open(1 ether, 100 ether);
        treasury.deposit{value: 100 ether}(address(art));
        skip(5 days);
        assertEq(engine.currentBid(address(art)), 1.5 ether);
        vm.prank(team);
        engine.configureBid(address(art), 1.5 ether, 100 ether, 10_000, 1_500, true);
        assertEq(engine.currentBid(address(art)), 1.5 ether);
    }

    /// Pausing and reopening does not get round the rule, and a paused bid does not climb.
    function test_pausingDoesNotHelpABidJump() public {
        _open(1 ether, 50 ether);
        treasury.deposit{value: 100 ether}(address(art));
        vm.prank(team);
        engine.configureBid(address(art), 1 ether, 50 ether, 10_000, 1_500, false);
        skip(30 days);
        assertEq(engine.curvePrice(address(art)), 1 ether);
        assertEq(engine.currentBid(address(art)), 0);
        vm.startPrank(team);
        vm.expectRevert(abi.encodeWithSelector(BuybackEngine.BidCannotJump.selector, 1 ether));
        engine.configureBid(address(art), 1.01 ether, 50 ether, 1_000, 1_500, true);
        engine.configureBid(address(art), 1 ether, 50 ether, 1_000, 1_500, true);
        vm.stopPrank();
        assertEq(engine.currentBid(address(art)), 1 ether);
    }

    /// With no money behind it the curve runs ahead, but that rise is worth nothing: it cannot be
    /// locked in as a new base.
    function test_aRiseWithoutMoneyCannotBecomeTheBase() public {
        _open(1 ether, 50 ether);
        treasury.deposit{value: 1.2 ether}(address(art));
        skip(10 days); // the curve says 2 ETH, the budget can pay 1.2
        assertEq(engine.curvePrice(address(art)), 2 ether);
        assertEq(engine.currentBid(address(art)), 1.2 ether);
        vm.prank(team);
        vm.expectRevert(abi.encodeWithSelector(BuybackEngine.BidCannotJump.selector, 1.2 ether));
        engine.configureBid(address(art), 1.3 ether, 50 ether, 1_000, 1_500, true);
    }

    /// Emptying the budget first does not reopen the choice of price either.
    function test_anEmptyBudgetDoesNotAllowAJump() public {
        _open(1 ether, 50 ether);
        treasury.deposit{value: 1 ether}(address(art));
        art.mint(alice, 1);
        vm.prank(alice);
        art.safeTransferFrom(alice, address(engine), 1, abi.encode(1 ether));
        assertEq(treasury.budgetOf(address(art)), 0);
        vm.prank(team);
        vm.expectRevert(abi.encodeWithSelector(BuybackEngine.BidCannotJump.selector, 0.85 ether));
        engine.configureBid(address(art), 50 ether, 50 ether, 0, 0, true);
    }

    /// Whatever a steward does with its settings, the bid never rises faster than doubling in a day.
    function testFuzz_theBidNeverOutrunsItsSpeedLimit(uint256[8] memory moves) public {
        _open(1 ether, type(uint128).max);
        vm.deal(address(this), type(uint128).max);
        treasury.deposit{value: 1e30}(address(art));
        uint256 bid = 1 ether;
        for (uint256 i; i < 8; ++i) {
            uint256 m = moves[i];
            uint256 wait = m % 3 days;
            skip(wait);
            uint256 now_ = engine.currentBid(address(art));
            // linear within one setting, so at most (1 + days waited) times where it was
            assertLe(now_, bid + bid * wait / 1 days + 1);
            uint256 base = bound(m >> 32, 1 gwei, now_ * 2);
            uint16 speed = uint16((m >> 200) % 10_001);
            vm.prank(team);
            if (base > now_) {
                vm.expectRevert(abi.encodeWithSelector(BuybackEngine.BidCannotJump.selector, now_));
            }
            engine.configureBid(address(art), uint128(base), type(uint128).max, speed, 1_500, true);
            uint256 after_ = engine.currentBid(address(art));
            assertLe(after_, now_);
            bid = after_;
        }
    }

    // ---------------------------------------------------------------- opening with money waiting

    /// If money is already there, a new bid buys nothing for a day, so the steward cannot open it high
    /// and be the only one who sells.
    function test_openingOnExistingMoneyWaitsADay() public {
        treasury.deposit{value: 10 ether}(address(art));
        _open(9 ether, 9 ether);
        uint256 opens = block.timestamp + 1 days;
        assertEq(engine.opensAt(address(art)), opens);
        assertFalse(engine.isFillable(address(art)));
        art.mint(team, 1);
        vm.prank(team);
        vm.expectRevert(abi.encodeWithSelector(BuybackEngine.NotOpenYet.selector, opens));
        art.safeTransferFrom(team, address(engine), 1, abi.encode(uint256(0)));

        // by then everyone has seen it, and alice is first
        skip(1 days);
        assertTrue(engine.isFillable(address(art)));
        art.mint(alice, 2);
        vm.prank(alice);
        art.safeTransferFrom(alice, address(engine), 2, abi.encode(uint256(9 ether)));
        assertEq(art.ownerOf(2), address(vault));
    }

    // ---------------------------------------------------------------- selling by sending

    /// A collection that stops contracts from pulling tokens: `sell` cannot work, sending does.
    function test_sellBySending_worksWhereContractsMayNotPull() public {
        _open(1 ether, 3 ether);
        treasury.deposit{value: 10 ether}(address(art));
        art.mint(alice, 1);
        vm.startPrank(alice);
        art.approve(address(engine), 1);
        vm.expectRevert(
            abi.encodeWithSelector(MockRestrictedNFT.OperatorNotAllowed.selector, address(engine))
        );
        engine.sell(address(art), 1, 0);

        uint256 before = alice.balance;
        art.safeTransferFrom(alice, address(engine), 1, abi.encode(uint256(1 ether)));
        vm.stopPrank();
        assertEq(alice.balance - before, 1 ether);
        assertEq(art.ownerOf(1), address(vault));
        (address c, uint256 id, uint128 price,,,,) = vault.holdings(1);
        assertEq(c, address(art));
        assertEq(id, 1);
        assertEq(price, 1 ether);
    }

    /// The strictest collections also stop contracts from sending on what they own. The project allows
    /// the engine and the Vault once, and everything works, the auction at the end included.
    function test_strictCollectionsNeedTheProjectToAllowTwoContracts() public {
        vm.prank(team);
        art.setStrict(true);
        _open(1 ether, 3 ether);
        treasury.deposit{value: 10 ether}(address(art));
        art.mint(alice, 1);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(MockRestrictedNFT.OperatorNotAllowed.selector, address(engine))
        );
        art.safeTransferFrom(alice, address(engine), 1, abi.encode(uint256(0)));

        vm.startPrank(team);
        art.allow(address(engine), true);
        art.allow(address(vault), true);
        vm.stopPrank();
        vm.prank(alice);
        art.safeTransferFrom(alice, address(engine), 1, abi.encode(uint256(0)));

        vm.startPrank(gov);
        vault.governanceUnlock(1);
        vault.startAuction(1);
        vm.stopPrank();
        uint256 price = vault.auctionPrice(1);
        vm.prank(bob);
        vault.buy{value: price}(1);
        assertEq(art.ownerOf(1), bob);
    }

    function test_sellBySending_respectsTheMinimum_andRefusesAccidents() public {
        _open(1 ether, 3 ether);
        treasury.deposit{value: 10 ether}(address(art));
        art.mint(alice, 1);
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(BuybackEngine.BidBelowMinimum.selector, 1 ether, 2 ether));
        art.safeTransferFrom(alice, address(engine), 1, abi.encode(uint256(2 ether)));
        vm.expectRevert(BuybackEngine.MinPriceRequired.selector);
        art.safeTransferFrom(alice, address(engine), 1); // sent by mistake
        vm.expectRevert(BuybackEngine.MinPriceRequired.selector);
        art.safeTransferFrom(alice, address(engine), 1, hex"01");
        vm.stopPrank();
        assertEq(art.ownerOf(1), alice);
    }

    /// A contract that lies about its tokens reaches only its own bid and its own money.
    function test_aLyingCollectionReachesOnlyItsOwnBudget() public {
        _open(1 ether, 3 ether);
        treasury.deposit{value: 10 ether}(address(art));
        LyingCollection liar = new LyingCollection(bob);
        vm.expectRevert(BuybackEngine.InactiveCollection.selector);
        liar.pretend(address(engine), bob, 0);

        vm.prank(bob);
        engine.configureBid(address(liar), 5 ether, 5 ether, 0, 0, true);
        vm.expectRevert(BuybackEngine.NothingToBid.selector); // it has no money of its own
        liar.pretend(address(engine), bob, 0);
        assertEq(treasury.budgetOf(address(art)), 10 ether);

        // Collections anyone can open never become prizes that cost a winner their points.
        treasury.deposit{value: 50 ether}(address(liar));
        for (uint256 i; i < 10; ++i) {
            liar.pretend(address(engine), bob, 0);
        }
        for (uint256 id = 1; id <= vault.holdingCount(); ++id) {
            assertFalse(vault.isPlayersHolding(id));
        }
    }

    // ---------------------------------------------------------------- permanent wiring

    function test_moneyAndNftsCannotBeRedirected() public {
        VaultRaffle other =
            new VaultRaffle(gov, points, address(vault), IRandomnessProvider(address(randomness)));
        vm.startPrank(gov);
        vm.expectRevert(Treasury.AlreadySet.selector);
        treasury.setSpender(address(this));
        vm.expectRevert(Vault.AlreadySet.selector);
        vault.setEngine(address(this));
        vm.expectRevert(Vault.AlreadySet.selector);
        vault.setRaffle(IVaultRaffle(address(other)));
        vm.expectRevert(Vault.AlreadySet.selector);
        vault.setRaffle(IVaultRaffle(address(0)));

        // and the first time it has to be a contract, so a typo cannot lock the money away
        Treasury t = new Treasury(gov);
        vm.expectRevert(Treasury.NotAContract.selector);
        t.setSpender(alice);
        Vault v = new Vault(gov, t, pushOracle);
        vm.expectRevert(Vault.NotAContract.selector);
        v.setEngine(alice);
        vm.expectRevert(Vault.NotAContract.selector);
        v.setRaffle(IVaultRaffle(alice));
        vm.stopPrank();
    }

    /// Even governance can only let NFTs out at the weekly pace.
    function test_governanceCannotEmptyTheVault() public {
        _open(1 ether, 3 ether);
        treasury.deposit{value: 50 ether}(address(art));
        for (uint256 id = 1; id <= 5; ++id) {
            art.mint(alice, id);
            vm.prank(alice);
            art.safeTransferFrom(alice, address(engine), id, abi.encode(uint256(0)));
        }
        vm.startPrank(gov);
        vault.governanceUnlock(1);
        vm.expectRevert(Vault.ReleaseCapReached.selector);
        vault.governanceUnlock(2);
        skip(7 days);
        vault.governanceUnlock(2);
        vm.stopPrank();
    }

    function test_playersShareOnlyWhereTheOwnerSwitchedItOn() public {
        _open(1 ether, 3 ether);
        treasury.deposit{value: 50 ether}(address(art));
        for (uint256 id = 1; id <= 10; ++id) {
            if (id == 6) {
                vm.prank(gov);
                vault.setPlayersCollection(address(art), true);
            }
            art.mint(alice, id);
            vm.prank(alice);
            art.safeTransferFrom(alice, address(engine), id, abi.encode(uint256(0)));
        }
        for (uint256 id = 1; id <= 9; ++id) {
            assertFalse(vault.isPlayersHolding(id));
        }
        assertTrue(vault.isPlayersHolding(10)); // the fifth since it was switched on
        vm.prank(team);
        vm.expectRevert();
        vault.setPlayersCollection(address(art), false);
    }
}
