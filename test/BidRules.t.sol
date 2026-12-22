// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Base} from "./Base.t.sol";
import {BuybackEngine} from "../src/BuybackEngine.sol";
import {FloorPledge} from "../src/FloorPledge.sol";
import {FloorPledgeFactory} from "../src/FloorPledgeFactory.sol";
import {Vault} from "../src/Vault.sol";
import {IWETH} from "../src/interfaces/IFloorGuard.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {MockWETH} from "./mocks/MockWETH.sol";

contract TeamNft is ERC721, Ownable {
    uint256 public next;

    constructor(address owner_) ERC721("Team", "TEAM") Ownable(owner_) {}

    function mint(address to) external returns (uint256 id) {
        _mint(to, id = ++next);
    }
}

/// @notice The one rule that protects a collection's money from everyone, its own steward and the protocol
///         owner included: the bid never jumps. Only time raises it, and at a limited speed, so a price is
///         open to every holder before a higher one is. And nobody can dip it for a moment to turn away a
///         seller: whoever lowers it starts it from the bottom. Every attack found in the three reviews of
///         December 2026 is replayed here.
contract BidRulesTest is Base {
    uint256 internal constant MIN = 0.0001 ether;
    uint256 internal constant DOUBLING = 6 hours;

    TeamNft internal art;
    address internal team = makeAddr("team");
    address internal guardian = makeAddr("guardian");

    function setUp() public override {
        super.setUp();
        art = new TeamNft(team);
        vm.prank(gov);
        engine.setGuardian(guardian);
        vm.deal(address(this), 1e9 ether);
    }

    function _configure(address who, uint256 base, uint256 cap, uint16 growth, uint16 step, bool active)
        internal
    {
        vm.prank(who);
        engine.configureBid(address(art), uint128(base), uint128(cap), growth, step, active);
    }

    function _bid() internal view returns (uint256) {
        return engine.currentBid(address(art));
    }

    function _pay(uint256 amount) internal {
        treasury.deposit{value: amount}(address(art));
    }

    function _sell(address who) internal returns (uint256 paid) {
        uint256 id = art.mint(who);
        uint256 before = who.balance;
        vm.prank(who);
        art.safeTransferFrom(who, address(engine), id, abi.encode(uint256(0)));
        paid = who.balance - before;
    }

    // ---------------------------------------------------------------- the climb

    /// From a ten-thousandth of an ETH the bid doubles every six hours until it meets the base, and climbs
    /// slowly from there.
    function test_theClimb() public {
        _pay(100 ether);
        _configure(team, 1 ether, 1.2 ether, 1_000, 500, true);
        assertEq(_bid(), MIN);
        skip(3 hours);
        assertEq(_bid(), MIN * 3 / 2);
        skip(3 hours);
        assertEq(_bid(), 2 * MIN);
        skip(66 hours); // three days in
        assertEq(_bid(), 0.4096 ether);
        skip(6 hours);
        assertEq(_bid(), 0.8192 ether);
        uint256 rest = 4_768; // seconds from 0.8192 to 1 ETH at 0.8192 ETH in six hours
        skip(rest - 1);
        assertLt(_bid(), 1 ether);
        skip(1);
        assertEq(_bid(), 1 ether);
        skip(1 days);
        assertEq(_bid(), 1.1 ether);
        skip(10 days);
        assertEq(_bid(), 1.2 ether); // the cap
    }

    /// The same whatever the numbers: never falls while nobody acts, never more than doubles in six hours,
    /// and it does get to its base.
    function testFuzz_theClimbKeepsItsSpeedLimit(uint256 base, uint256 t1, uint256 t2, uint16 growth) public {
        base = bound(base, MIN, 1e6 ether);
        growth = uint16(bound(growth, 0, engine.MAX_GROWTH_BPS_PER_DAY()));
        _pay(1e8 ether);
        _configure(team, base, 1e7 ether, growth, 500, true);
        skip(bound(t1, 0, 60 days));
        uint256 before = _bid();
        uint256 wait = bound(t2, 0, 60 days);
        skip(wait);
        assertGe(_bid(), before);
        assertLe(_bid(), _limit(before, wait));
        skip(60 days);
        assertGe(_bid(), base);
    }

    /// The most a bid can grow to in `wait`: doubling every six hours, each doubling a straight line.
    function _limit(uint256 from, uint256 wait) internal pure returns (uint256) {
        uint256 whole = wait / DOUBLING;
        if (whole > 80) return type(uint256).max;
        uint256 top = from << whole;
        return top + top * (wait % DOUBLING) / DOUBLING + (1 << whole) + 1; // rounding
    }

    // ---------------------------------------------------------------- the rule

    /// Whatever the steward, the owner, the guardian, sellers and people with money do, in any order:
    /// no call raises the bid, and between calls it keeps to its speed limit.
    function testFuzz_nothingAnybodyDoesRaisesTheBid(uint256[40] memory moves) public {
        for (uint256 i; i < moves.length; ++i) {
            uint256 r = moves[i];
            uint256 x = r >> 16;
            uint256 before = _bid();
            uint256 allowed = before > MIN ? before : MIN;
            uint256 op = r % 9;
            if (op < 2) {
                uint256 wait = x % 2 days;
                skip(wait);
                assertLe(_bid(), _limit(allowed, wait), "faster than its speed limit");
                continue;
            }
            _move(op, x, r);
            assertLe(_bid(), allowed, "a call raised the bid");
        }
    }

    function _move(uint256 op, uint256 x, uint256 r) internal {
        if (op == 2) {
            _pay(x % 20 ether + 1);
        } else if (op == 3 || op == 4) {
            if (engine.isFillable(address(art))) _sell(op == 3 ? alice : team);
        } else if (op < 8) {
            address who = op == 5 ? gov : team;
            uint256 base = bound(x, MIN, 1_000 ether);
            uint256 cap = bound(x >> 40, base, 10_000 ether);
            vm.prank(who);
            try engine.configureBid(
                address(art),
                uint128(base),
                uint128(cap),
                uint16((r >> 200) % 5_001),
                uint16((r >> 220) % 5_001),
                (r >> 240) % 4 != 0
            ) {}
            catch {
                assertTrue(who == team && engine.onHold(address(art))); // the only reason to refuse
            }
        } else {
            (, uint128 cap,,,,,) = engine.bids(address(art));
            vm.startPrank(guardian);
            if (cap == 0) {
                vm.expectRevert(BuybackEngine.InactiveCollection.selector); // never opened
                engine.pauseBid(address(art));
            } else if ((r >> 240) % 3 == 0) {
                engine.pauseBid(address(art));
            } else {
                // never refused, whatever the terms are by then
                uint256 base = bound(x, MIN, 1_000 ether);
                engine.lowerBid(address(art), uint128(base), uint128(bound(x >> 40, base, 10_000 ether)));
            }
            vm.stopPrank();
        }
    }

    /// Terms leave the bid where it stands, shut it, or send it to the bottom. There is nothing in between,
    /// so nobody can lower it by just as much as it takes to refuse the seller they see coming. And once it
    /// has been down it stays down: nothing but time brings it back.
    function testFuzz_whoeverLowersTheBidGivesUpTheClimb(uint256[12] memory moves, uint256 wait) public {
        _pay(100 ether);
        _configure(team, 50 ether, 200 ether, 2_000, 1_000, true);
        skip(bound(wait, 0, 30 days));
        uint256 start = _bid();
        bool dipped;
        for (uint256 i; i < moves.length; ++i) {
            uint256 r = moves[i];
            uint256 before = _bid();
            uint256 op = 2 + (r % 5 == 0 ? 0 : 2 + r % 5); // money, the owner, the steward, the guardian
            _move(op, r >> 16, r);
            uint256 now_ = _bid();
            assertTrue(now_ == before || now_ == 0 || now_ == MIN, "a dip that keeps some of the climb");
            if (now_ < start) dipped = true;
            if (dipped) assertLe(now_, MIN, "came back without the time it takes");
        }
    }

    /// Whenever the bid shows a price, anybody can have it. There is no state in which the price rises
    /// while the door is shut.
    function testFuzz_everyPriceIsOpenToEverybody(uint256[24] memory moves) public {
        for (uint256 i; i < moves.length; ++i) {
            uint256 r = moves[i];
            if (r % 9 < 2) skip((r >> 16) % 2 days);
            else _move(r % 9, r >> 16, r);

            uint256 price = _bid();
            assertEq(engine.isFillable(address(art)), price >= MIN);
            uint256 state = vm.snapshotState();
            if (price >= MIN) {
                assertEq(_sell(bob), price);
            } else {
                uint256 id = art.mint(bob);
                vm.prank(bob);
                vm.expectRevert();
                art.safeTransferFrom(bob, address(engine), id, abi.encode(uint256(0)));
            }
            vm.revertToState(state);
        }
    }

    /// Setting the terms again and again, or dropping dust into the budget, does not beat the speed limit by
    /// more than the documented hours: about four to double, instead of six.
    function test_restartingTheClimbAllTheTimeGainsLittle() public {
        _pay(1e6 ether);
        _configure(team, 1_000 ether, 1_000 ether, 0, 0, true);
        uint256 start = block.timestamp;
        while (_bid() < 2 * MIN) {
            skip(1 minutes);
            _configure(team, 1_000 ether, 1_000 ether, 0, 0, true);
        }
        assertGt(block.timestamp - start, 4 hours);
    }

    // ---------------------------------------------------------------- terms

    /// A higher base is reached by climbing, from where the bid stands. So is anything else that changes at a
    /// base at or above the standing bid. A lower base starts the climb from the bottom.
    function test_changingTheBase() public {
        _pay(100 ether);
        _configure(team, 1 ether, 50 ether, 1_000, 500, true);
        _climbToBase(address(art));
        _configure(team, 4 ether, 50 ether, 1_000, 500, true);
        assertEq(_bid(), 1 ether);
        skip(12 hours);
        assertEq(_bid(), 4 ether);
        _configure(team, 4 ether, 10 ether, 3_000, 600, true); // the bid itself is not touched
        assertEq(_bid(), 4 ether);
        _configure(team, 4 ether - 1, 10 ether, 3_000, 600, true);
        assertEq(_bid(), MIN);
        _configure(team, 0.5 ether, 10 ether, 1_000, 600, true);
        skip(75 hours);
        assertGe(_bid(), 0.5 ether);
    }

    /// A lower cap than the standing bid is a lower bid too.
    function test_aLowerCapStartsTheClimbAgain() public {
        _pay(100 ether);
        _configure(team, 1 ether, 50 ether, 1_000, 500, true);
        _climbToBase(address(art));
        skip(10 days);
        assertEq(_bid(), 2 ether);
        uint256 state = vm.snapshotState();
        _configure(team, 2 ether, 2 ether, 1_000, 500, true);
        assertEq(_bid(), 2 ether);
        vm.revertToState(state);
        _configure(team, 1.9 ether, 1.9 ether, 1_000, 500, true);
        assertEq(_bid(), MIN);
    }

    /// A new speed counts from now, not for the time that has already passed.
    function test_changingTheSpeedIsNotRetroactive() public {
        _pay(100 ether);
        _configure(team, 1 ether, 50 ether, 1_000, 500, true);
        _climbToBase(address(art));
        skip(5 days);
        assertEq(_bid(), 1.5 ether);
        _configure(team, 1.5 ether, 50 ether, 5_000, 500, true);
        assertEq(_bid(), 1.5 ether);
        skip(1 days);
        assertEq(_bid(), 2.25 ether);
    }

    /// A mistyped base is easy to put right, in both directions.
    function test_aTypoInTheBaseCanBeCorrected() public {
        _pay(100 ether);
        _configure(team, 0.016 ether, 50 ether, 1_000, 500, true); // meant 0.16
        skip(3 days);
        _configure(team, 0.16 ether, 50 ether, 1_000, 500, true);
        assertLt(_bid(), 0.03 ether);
        skip(1 days);
        assertGe(_bid(), 0.16 ether);
    }

    /// Repeated sales can push the base down to the smallest price and no further, and it comes back.
    function test_theBidCannotBePushedIntoTheGround() public {
        _pay(10 ether);
        _configure(team, 1 ether, 2 ether, 1_000, 5_000, true);
        for (uint256 i; i < 40; ++i) {
            _sell(alice);
        }
        (uint128 base,,,,,,) = engine.bids(address(art));
        assertEq(base, MIN);
        assertEq(_bid(), MIN);
        _configure(team, 1 ether, 2 ether, 1_000, 500, true);
        skip(4 days);
        assertGe(_bid(), 1 ether);
    }

    // ---------------------------------------------------------------- the attacks, replayed

    /// Review A, finding 2. A project waits until its pledge has filled up, opens its bid high, sends the
    /// money on and sells one token to itself, all in one block. It used to get everything.
    function test_attack_openFlushAndSellToYourself() public {
        FloorPledgeFactory factory = new FloorPledgeFactory(treasury, IWETH(address(new MockWETH())));
        vm.prank(team);
        FloorPledge pledge = factory.create(address(art), 10_000, type(uint40).max);
        vm.deal(address(pledge), 10 ether);

        _configure(team, 10 ether, 10 ether, 5_000, 0, true);
        pledge.flush();
        assertEq(_sell(team), MIN);
        assertEq(treasury.budgetOf(address(art)), 10 ether - MIN);

        // The same with a bid that has been open for a year and has eaten its budget: whoever sends the next
        // payment on gets nothing extra for it.
        skip(365 days);
        _sell(alice);
        assertEq(treasury.budgetOf(address(art)), 0);
        vm.deal(address(pledge), 10 ether);
        pledge.flush();
        assertEq(_bid(), MIN);
    }

    /// Review B, findings 1 and 2. A steward shuts the bid, lets time pass and opens it for itself. Every
    /// way back in starts at the bottom, in public.
    function test_attack_shutTheOthersOutAndLetThePriceClimb() public {
        _pay(100 ether);
        _configure(team, 100 ether, 100 ether, 5_000, 0, true);
        skip(2 days);
        uint256 before = _bid();
        _configure(team, 100 ether, 100 ether, 5_000, 0, false);
        assertFalse(engine.isFillable(address(art)));
        skip(30 days);
        assertEq(engine.curvePrice(address(art)), before); // a paused bid does not climb
        _configure(team, 100 ether, 100 ether, 5_000, 0, true);
        assertEq(_bid(), MIN);
        assertLt(_sell(team), before);
    }

    /// Review B, finding 3. Fees paid on one's own collection cannot come back in the same transaction, so
    /// they cannot be borrowed for one.
    function test_attack_moneyInAndOutInOneTransaction() public {
        _configure(team, 1_000 ether, 1_000 ether, 0, 0, true);
        skip(30 days);
        _pay(1_000 ether);
        assertEq(_sell(team), MIN);
    }

    /// Review B, finding 7. A bid the guardian has stopped stays stopped until the protocol owner looks.
    function test_attack_undoTheGuardiansPause() public {
        _pay(10 ether);
        _configure(team, 1 ether, 2 ether, 1_000, 500, true);
        _climbToBase(address(art));
        vm.prank(guardian);
        engine.pauseBid(address(art));
        assertEq(_bid(), 0);
        assertTrue(engine.onHold(address(art)));
        vm.prank(team);
        vm.expectRevert(BuybackEngine.OnHold.selector);
        engine.configureBid(address(art), 1 ether, 2 ether, 1_000, 500, true);
        _configure(team, 0.5 ether, 2 ether, 1_000, 500, false); // may prepare, not open
        assertTrue(engine.onHold(address(art)));

        _configure(gov, 0.5 ether, 2 ether, 1_000, 500, true);
        assertFalse(engine.onHold(address(art)));
        assertEq(_bid(), MIN);
        _configure(team, 0.5 ether, 2 ether, 1_000, 500, false); // and the steward's own pause is its own
        _configure(team, 0.5 ether, 2 ether, 1_000, 500, true);
    }

    /// Review B, finding 12. Nobody can put a Vault NFT up for auction and buy it before others have seen
    /// it, not even the owner.
    function test_attack_auctionAndBuyInOneTransaction() public {
        _pay(10 ether);
        _configure(team, 1 ether, 2 ether, 1_000, 500, true);
        _climbToBase(address(art));
        _sell(alice);
        vm.deal(gov, 100 ether);
        vm.startPrank(gov);
        vault.governanceUnlock(1);
        vault.startAuction(1);
        uint256 opens = block.timestamp + vault.AUCTION_NOTICE();
        uint256 opening = vault.auctionPrice(1);
        vm.expectRevert(abi.encodeWithSelector(Vault.TooEarly.selector, opens));
        vault.buy{value: opening}(1);
        vm.stopPrank();
        skip(1 days - 1);
        assertEq(vault.auctionPrice(1), opening);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(Vault.TooEarly.selector, opens));
        vault.buy{value: opening}(1);
        skip(1);
        vm.prank(bob);
        vault.buy{value: opening}(1);
        assertEq(art.ownerOf(1), bob);
    }

    /// Third review, finding 1. A steward who sees each sale before it is mined cuts the base to just under
    /// the seller's minimum in front of it and puts it back behind it. That used to cost one percent of the
    /// price and four minutes, so the bid climbed on while nobody could sell, up to the whole budget: 100 ETH
    /// for the steward's one token. Now the first seller turned away costs the whole climb.
    function test_attack_refuseTheSalesYouSeeComing() public {
        _pay(100 ether);
        _configure(team, 1_000 ether, 1_000 ether, 0, 0, true);
        while (_bid() < 1 ether) skip(10 minutes);
        uint256 shown = _bid();
        uint256 minPrice = shown * 99 / 100;
        uint256 id = art.mint(alice);

        _configure(team, minPrice - 1, 1_000 ether, 0, 0, true);
        vm.expectRevert(abi.encodeWithSelector(BuybackEngine.BidBelowMinimum.selector, MIN, minPrice));
        vm.prank(alice);
        art.safeTransferFrom(alice, address(engine), id, abi.encode(minPrice));
        _configure(team, 1_000 ether, 1_000 ether, 0, 0, true);
        assertEq(_bid(), MIN);

        // The same again and again: in thirty days the steward gets nowhere, and in the end the holder sells.
        uint256 end = block.timestamp + 30 days;
        uint256 highest;
        while (block.timestamp < end) {
            skip(1 hours);
            if (_bid() >= 1 ether) {
                _configure(team, 0.99 ether, 1_000 ether, 0, 0, true);
                _configure(team, 1_000 ether, 1_000 ether, 0, 0, true);
            }
            if (_bid() > highest) highest = _bid();
        }
        assertLt(highest, 1.2 ether); // the steward's own waiting between two looks
        assertEq(treasury.budgetOf(address(art)), 100 ether);
    }

    /// Third review, finding 6a. The drop after each sale limits what one party can sell at once. A steward
    /// who sets it to zero in front of its own sales used to get the full price for every one of them.
    function test_attack_noDropForYourOwnSales() public {
        _pay(100 ether);
        _configure(team, 1.5 ether, 1.5 ether, 1_000, 1_500, true);
        _climbToBase(address(art));
        _configure(team, 1.5 ether, 1.5 ether, 1_000, 1_499, true);
        assertEq(_bid(), MIN);
        // a bigger drop protects the budget better, and does not touch the bid
        skip(4 days);
        assertEq(_bid(), 1.5 ether);
        _configure(team, 1.5 ether, 1.5 ether, 1_000, 2_000, true);
        assertEq(_bid(), 1.5 ether);
    }

    /// Third review, finding 4. The guardian's stop used to be refused when the prices it named were above
    /// those of the moment, so one sale or one call by the steward in front of it was enough to prevent it.
    function test_attack_getInFrontOfTheGuardian() public {
        _pay(100 ether);
        _configure(team, 1 ether, 50 ether, 1_000, 1_500, true);
        _climbToBase(address(art));
        _configure(team, 1 ether, 40 ether, 1_000, 1_600, true);
        _sell(alice);
        (uint128 base,,,,,,) = engine.bids(address(art));
        assertLt(base, 1 ether);

        uint256 state = vm.snapshotState();
        vm.prank(guardian);
        engine.pauseBid(address(art));
        assertFalse(engine.isFillable(address(art)));
        vm.revertToState(state);

        // lowering with the old numbers changes nothing for the worse and does not fail
        uint256 standing = _bid();
        vm.prank(guardian);
        engine.lowerBid(address(art), 1 ether, 50 ether);
        (uint128 base2, uint128 cap2,,,,,) = engine.bids(address(art));
        assertEq(base2, base);
        assertEq(cap2, 40 ether);
        assertEq(_bid(), standing);
    }

    /// Third review, finding 6b. At a drop of a third or more, one token given away for a ten-thousandth of an
    /// ETH took the base with it, and the bid needed the steward to come back. Now one sale takes the base
    /// down by half and one step at most.
    function test_attack_giveOneTokenAwayToWipeOutTheBase() public {
        _pay(100 ether);
        uint16[5] memory steps = [uint16(500), 1_500, 2_500, 3_334, 5_000];
        uint256[5] memory left = [uint256(0.8075 ether), 0.4675 ether, 0.375 ether, 0.3333 ether, 0.25 ether];
        for (uint256 i; i < 5; ++i) {
            uint256 state = vm.snapshotState();
            _configure(team, 1 ether, 2 ether, 1_000, steps[i], true);
            assertEq(_sell(alice), MIN);
            (uint128 base,,,,,,) = engine.bids(address(art));
            assertEq(base, left[i]);
            skip(4 days);
            assertGe(_bid(), left[i]);
            vm.revertToState(state);
        }
    }
}
