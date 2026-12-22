// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Base} from "./Base.t.sol";
import {FloorPledge} from "../src/FloorPledge.sol";
import {FloorPledgeFactory} from "../src/FloorPledgeFactory.sol";
import {IWETH} from "../src/interfaces/IFloorGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {WETH9Code} from "./mocks/WETH9Code.sol";

/// @dev A project wallet that calls back into its pledge while it is being paid.
contract ReentrantProject {
    FloorPledge public pledge;
    bytes public onPaid;
    bool public lastOk;
    bool public swallow;

    function create(FloorPledgeFactory f, address c, uint16 bps) external returns (FloorPledge) {
        pledge = f.create(c, bps, 0);
        return pledge;
    }

    function arm(bytes calldata data, bool swallow_) external {
        onPaid = data;
        swallow = swallow_;
    }

    receive() external payable {
        if (onPaid.length == 0) return;
        (bool ok,) = address(pledge).call(onPaid);
        lastOk = ok;
        if (!swallow) require(ok);
    }
}

/// @dev Takes the money, refuses it, burns all the gas it is given, or answers with a wall of data.
contract MoodyProject {
    uint256 public mood;

    function create(FloorPledgeFactory f, address c, uint16 bps) external returns (FloorPledge) {
        return f.create(c, bps, 0);
    }

    function setMood(uint256 mood_) external {
        mood = mood_;
    }

    function withdraw(FloorPledge pledge, address payable to) external {
        pledge.withdraw(to);
    }

    receive() external payable {
        uint256 m = mood;
        if (m < 2) return;
        if (m == 2) revert("not today");
        if (m == 3) {
            while (true) {}
        }
        assembly {
            if eq(m, 4) { revert(0, 190000) }
            return(0, 190000)
        }
    }
}

contract CheapSender {
    function viaTransfer(address payable to) external payable {
        to.transfer(msg.value);
    }

    function viaSend(address payable to) external payable {
        require(to.send(msg.value));
    }
}

/// @notice The pledge against the real code of wrapped ETH, checked by a model written from its
///         documentation.
contract PledgeModelTest is Base {
    IERC20 internal constant WETH = IERC20(0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2);
    FloorPledgeFactory internal factory;
    FloorPledge internal pledge;
    address internal team = makeAddr("team");

    function setUp() public override {
        super.setUp();
        vm.etch(address(WETH), WETH9Code.CODE);
        factory = new FloorPledgeFactory(treasury, IWETH(address(WETH)));
        vm.deal(address(this), type(uint128).max);
    }

    function _create(uint256 bps, uint256 lock) internal {
        vm.prank(team);
        pledge = factory.create(address(nft), uint16(bps), uint40(lock));
    }

    function _pay(uint256 amount) internal {
        (bool ok,) = address(pledge).call{value: amount}("");
        assertTrue(ok);
    }

    // ---------------------------------------------------------------- lowering takes notice

    struct Model {
        uint256 bps;
        uint256 next;
        uint256 nextAt; // 0: nothing announced
        uint256 lock;
        uint256 waiting; // arrived and not split yet
        uint256 floor; // what the floor must have received
    }

    /// Everything waiting is split under the pledge in force; only then does an announced lower one start.
    function _flushed(Model memory m) internal view {
        m.floor += m.waiting * m.bps / 10_000;
        m.waiting = 0;
        if (m.nextAt != 0 && block.timestamp >= m.nextAt) (m.bps, m.next, m.nextAt) = (m.next, 0, 0);
    }

    /// Random payments, flushes and changes, with time jumping on and around the two deadlines.
    function testFuzz_thePledgeKeepsItsWord(uint256 seed, uint40 lock0, uint16 bps0) public {
        Model memory m;
        m.bps = bound(bps0, 1, 10_000);
        m.lock = uint40(bound(lock0, 0, block.timestamp + 400 days));
        _create(m.bps, m.lock);
        for (uint256 i; i < 60; ++i) {
            seed = uint256(keccak256(abi.encode(seed)));
            _step(m, seed);
            assertEq(pledge.pledgeBps(), m.bps, "pledge");
            assertEq(pledge.nextPledgeAt(), m.nextAt, "notice");
            assertEq(pledge.lockedUntil(), m.lock, "lock");
            assertEq(treasury.budgetOf(address(nft)), m.floor, "floor");
            (uint256 toFloor,) = pledge.pending();
            assertEq(toFloor, m.waiting * m.bps / 10_000, "pending");
        }
    }

    function _step(Model memory m, uint256 seed) internal {
        uint256 op = seed % 7;
        uint256 x = (seed >> 16) % 10_002;
        if (op <= 1) {
            uint256 state = vm.snapshotState();
            Model memory after_ = Model(m.bps, m.next, m.nextAt, m.lock, m.waiting, m.floor);
            _flushed(after_);
            bool allowed = x <= 10_000 && (x >= after_.bps || block.timestamp >= m.lock);
            vm.prank(team);
            try pledge.setPledge(uint16(x)) {
                assertTrue(allowed, "lowered under a lock");
                if (x >= after_.bps) (after_.bps, after_.next, after_.nextAt) = (x, 0, 0);
                else (after_.next, after_.nextAt) = (x, block.timestamp + 30 days);
                (m.bps, m.next, m.nextAt) = (after_.bps, after_.next, after_.nextAt);
                (m.waiting, m.floor) = (after_.waiting, after_.floor);
            } catch {
                assertFalse(allowed, "an allowed change was refused");
                vm.revertToState(state);
            }
        } else if (op == 2) {
            uint256 until = _nearby(seed >> 32, m);
            vm.prank(team);
            try pledge.lockPledge(uint40(until)) {
                assertTrue(until > block.timestamp && until > m.lock, "a lock was shortened");
                _flushed(m);
                (m.next, m.nextAt, m.lock) = (0, 0, until);
            } catch {
                assertFalse(until > block.timestamp && until > m.lock, "a lock was refused");
            }
        } else if (op == 3) {
            pledge.flush();
            _flushed(m);
        } else if (op == 4) {
            _pay(x);
            m.waiting += x;
        } else {
            uint256 to = _nearby(seed >> 32, m);
            if (to > block.timestamp) vm.warp(to);
        }
    }

    /// One second before a deadline, on it, one after, or some days from now.
    function _nearby(uint256 r, Model memory m) internal view returns (uint256) {
        uint256 anchor = r % 3 == 0 && m.nextAt != 0
            ? m.nextAt
            : (r % 3 == 1 && m.lock != 0 ? m.lock : block.timestamp + (r >> 8) % 45 days);
        return anchor + (r >> 200) % 3 - 1;
    }

    // ---------------------------------------------------------------- every wei is accounted for

    /// With enough gas `flush` goes through whatever the project does.
    function testFuzz_flushNeverFails(uint256 seed) public {
        MoodyProject proj = new MoodyProject();
        pledge = proj.create(factory, address(nft), uint16(1 + seed % 10_000));
        uint256 floor;
        uint256 sent;
        uint256 withdrawn;
        for (uint256 i; i < 25; ++i) {
            seed = uint256(keccak256(abi.encode(seed)));
            proj.setMood(seed % 6);
            uint256 plain = (seed >> 8) % 3 == 0 ? 0 : (seed >> 16) % 5 ether;
            uint256 wrapped = (seed >> 10) % 3 == 0 ? 0 : (seed >> 80) % 5 ether;
            _pay(plain);
            IWETH(address(WETH)).deposit{value: wrapped}();
            WETH.transfer(address(pledge), wrapped);
            sent += plain + wrapped;
            floor += (plain + wrapped) * pledge.pledgeBps() / 10_000;
            pledge.flush{gas: 600_000}();
            assertEq(treasury.budgetOf(address(nft)), floor, "floor");
            assertEq(WETH.balanceOf(address(pledge)), 0);
            assertEq(address(pledge).balance, pledge.owedToProject());
            if ((seed >> 200) % 5 == 0 && pledge.owedToProject() != 0) {
                withdrawn += pledge.owedToProject();
                proj.withdraw(pledge, payable(bob));
            }
        }
        assertEq(
            sent, floor + address(proj).balance + address(pledge).balance + withdrawn, "a wei is missing"
        );
    }

    /// Whoever calls `flush` chooses the gas. No amount of it leaves the books wrong, and none lets money
    /// into the budget without the engine hearing of it, which is what stops a bid from jumping.
    function test_flushWithTooLittleGas() public {
        vm.prank(gov);
        engine.configureBid(address(nft), 1 ether, 5 ether, 1_000, 1_500, true);
        skip(30 days); // the climb has run far ahead of the empty budget
        _create(5_000, 0);
        _pay(1 ether);
        uint256 state = vm.snapshotState();
        uint256 worked;
        for (uint256 g = 30_000; g < 400_000; g += 1_000) {
            vm.cool(address(pledge));
            vm.cool(address(treasury));
            vm.cool(address(engine));
            try pledge.flush{gas: g}() {
                ++worked;
                assertEq(treasury.budgetOf(address(nft)), 0.5 ether);
                assertEq(address(pledge).balance, pledge.owedToProject());
                assertEq(engine.currentBid(address(nft)), 0.0001 ether, "the bid jumped");
            } catch {
                assertEq(address(pledge).balance, 1 ether);
            }
            vm.revertToState(state);
        }
        assertGt(worked, 100);
    }

    /// Being paid gives the project no way into its pledge. A lock, and naming a successor, are allowed at any
    /// time and harmless here; nothing else gets through.
    function test_reentrancyFromThePayout() public {
        address thief = makeAddr("thief");
        bytes[7] memory calls = [
            abi.encodeCall(FloorPledge.flush, ()),
            abi.encodeCall(FloorPledge.withdraw, (payable(thief))),
            abi.encodeCall(FloorPledge.setPledge, (uint16(10_000))),
            abi.encodeCall(FloorPledge.setPledge, (uint16(0))),
            abi.encodeCall(FloorPledge.lockPledge, (type(uint40).max)),
            abi.encodeCall(FloorPledge.rescueToken, (WETH)),
            abi.encodeCall(FloorPledge.rescueNft, (IERC721(address(WETH)), 1 ether))
        ];
        for (uint256 i; i < calls.length; ++i) {
            for (uint256 s; s < 2; ++s) {
                uint256 state = vm.snapshotState();
                ReentrantProject proj = new ReentrantProject();
                pledge = proj.create(factory, address(nft), 4_000);
                proj.arm(calls[i], s == 1);
                _pay(1 ether);
                pledge.flush();
                assertEq(treasury.budgetOf(address(nft)), 0.4 ether, "floor share");
                assertEq(address(proj).balance + pledge.owedToProject(), 0.6 ether, "project share");
                assertEq(address(pledge).balance, pledge.owedToProject());
                assertEq(thief.balance, 0);
                assertFalse(proj.lastOk(), "a call from inside the payout got through");
                assertEq(pledge.pledgeBps(), 4_000);
                assertEq(pledge.nextPledgeAt(), 0);
                vm.revertToState(state);
            }
        }
    }

    // ---------------------------------------------------------------- receiving

    /// Money arrives with 2,300 gas, whatever state the pledge is in.
    function test_receivesInEveryState() public {
        _create(5_000, 0);
        CheapSender sender = new CheapSender();
        for (uint256 i; i < 4; ++i) {
            vm.cool(address(pledge));
            sender.viaTransfer{value: 1 ether}(payable(address(pledge)));
            vm.cool(address(pledge));
            sender.viaSend{value: 1 ether}(payable(address(pledge)));
            vm.prank(team);
            if (i == 0) pledge.setPledge(100);
            else if (i == 1) pledge.lockPledge(type(uint40).max);
            else if (i == 2) pledge.flush();
        }
        assertEq(address(pledge).balance, 2 ether);
    }

    /// The way round the pledge that the December review found: wrapped ETH pretending to be an NFT.
    function test_wrappedEthIsNoNft() public {
        _create(10_000, type(uint40).max);
        IWETH(address(WETH)).deposit{value: 3 ether}();
        WETH.transfer(address(pledge), 3 ether);
        vm.startPrank(team);
        vm.expectRevert(FloorPledge.WethIsPledged.selector);
        pledge.rescueNft(IERC721(address(WETH)), 3 ether);
        vm.expectRevert(FloorPledge.WethIsPledged.selector);
        pledge.rescueToken(WETH);
        vm.stopPrank();
        pledge.flush();
        assertEq(treasury.budgetOf(address(nft)), 3 ether);
    }
}
