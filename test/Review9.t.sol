// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Base} from "./Base.t.sol";
import {BuybackEngine} from "../src/BuybackEngine.sol";
import {Marketplace} from "../src/Marketplace.sol";
import {Points} from "../src/Points.sol";
import {Vault} from "../src/Vault.sol";
import {MockRestrictedNFT} from "./mocks/MockRestrictedNFT.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";

contract PlainNFT is ERC721, Ownable {
    constructor(address owner_) ERC721("Plain", "PLN") Ownable(owner_) {}

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }
}

/// @dev A contract wallet that cannot take ETH.
contract NoEth is IERC721Receiver {
    function send(address c, address engine, uint256 id) external {
        ERC721(c).safeTransferFrom(address(this), engine, id, abi.encode(uint256(0)));
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }
}

/// @dev A collection that lies about who owns what, and makes calls of its own while it is being sold.
contract Chaos {
    address public owner;
    address public ownerOfEverything;
    address[] internal targets;
    bytes[] internal datas;
    uint256[] internal values;
    bool internal busy;
    bool public ran;

    constructor(address owner_, address ownerOfEverything_) {
        owner = owner_;
        ownerOfEverything = ownerOfEverything_;
    }

    receive() external payable {}

    function queue(address t, uint256 v, bytes calldata d) external {
        targets.push(t);
        values.push(v);
        datas.push(d);
    }

    function ownerOf(uint256) external view returns (address) {
        return ownerOfEverything;
    }

    function transferFrom(address, address, uint256) external {
        if (busy) return;
        busy = true;
        ran = true;
        for (uint256 i; i < targets.length; ++i) {
            (bool ok,) = targets[i].call{value: values[i]}(datas[i]);
            ok; // some of them work, for its own collection
        }
        busy = false;
    }

    function pretend(address engine, address from, uint256 id) external {
        BuybackEngine(engine).onERC721Received(address(this), from, id, abi.encode(uint256(0)));
    }
}

/// @dev The other side of a wash trade.
contract Alt is IERC721Receiver {
    address internal immutable boss = msg.sender;

    function offer(Marketplace m, address c, uint256 id) external payable returns (uint256) {
        return m.makeOffer{value: msg.value}(c, id, block.timestamp + 1);
    }

    function sellToEngine(address c, address engine, uint256 id) external {
        ERC721(c).safeTransferFrom(address(this), engine, id, abi.encode(uint256(0)));
        (bool ok,) = boss.call{value: address(this).balance}("");
        require(ok);
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }

    receive() external payable {}
}

/// @dev Owns a collection outright, trades it with itself and sells into its own bid.
contract PointFarmer {
    BuybackEngine internal immutable engine;
    Marketplace internal immutable market;
    Alt public immutable alt = new Alt();
    PlainNFT public immutable art;

    constructor(BuybackEngine engine_, Marketplace market_, uint256 n) {
        (engine, market) = (engine_, market_);
        art = new PlainNFT(address(this));
        for (uint256 id = 1; id <= n; ++id) {
            art.mint(address(this), id);
        }
        art.setApprovalForAll(address(market_), true);
    }

    receive() external payable {}

    function openBid(uint128 base) external {
        engine.configureBid(address(art), base, base, 0, 0, true);
    }

    function trade(uint256 id) external payable {
        uint256 offerId = alt.offer{value: msg.value}(market, address(art), id);
        market.acceptOffer(offerId, id, 0); // 98% comes back here, 2% goes to our own budget
    }

    function sell(uint256 id) external {
        alt.sellToEngine(address(art), address(engine), id);
    }
}

/// @notice Two hostile reviews of December 2026. What they broke and what is true of the bid is in BidRules,
///         PledgeModel and DeployRules; here are the claims that held, so that they keep holding, and the
///         limits that remain.
contract Review9Test is Base {
    PlainNFT internal art;
    address internal team = makeAddr("team");

    function setUp() public override {
        super.setUp();
        art = new PlainNFT(team);
        vm.deal(address(this), 1e9 ether);
    }

    // ---------------------------------------------------------------- claims that held

    /// The Treasury tells the engine about new money with a gas limit. Nobody can choose the gas of a
    /// deposit so that it lands and the notice does not.
    function test_theNoticeOfNewMoneyCannotBeStarved() public {
        vm.prank(team);
        engine.configureBid(address(art), 1 ether, 1_000 ether, 5_000, 1_500, true);
        treasury.deposit{value: 1 ether}(address(art));
        _climbToBase(address(art));
        skip(50 days); // the climb stands at 26 ETH, the bid at the 1 ETH there is
        uint256 state = vm.snapshotState();
        uint256 landed;
        for (uint256 g = 5_000; g < 130_000; g += 100) {
            vm.cool(address(treasury));
            vm.cool(address(engine));
            (bool ok,) = address(treasury).call{value: 100 ether, gas: g}(
                abi.encodeCall(treasury.deposit, (address(art)))
            );
            if (ok) {
                ++landed;
                assertEq(engine.currentBid(address(art)), 1 ether, "the bid jumped");
            }
            vm.revertToState(state);
        }
        assertGt(landed, 100);
    }

    /// A collection that lies about everything can lose its own money and nobody else's.
    function testFuzz_aLyingCollectionHurtsOnlyItself(uint256[3] memory seeds) public {
        vm.startPrank(gov);
        vault.setPlayersCollection(address(art), true);
        engine.configureBid(address(art), 1 ether, 3 ether, 1_000, 1_500, true);
        vm.stopPrank();
        treasury.deposit{value: 50 ether}(address(art));
        _climbToBase(address(art));
        for (uint256 id = 1; id <= 5; ++id) {
            art.mint(alice, id);
            vm.prank(alice);
            art.safeTransferFrom(alice, address(engine), id, abi.encode(uint256(0)));
        }
        vm.startPrank(gov);
        vault.governanceUnlock(1);
        vault.startAuction(1);
        vm.stopPrank();
        skip(1 days);

        Chaos c = new Chaos(address(this), address(vault));
        vm.deal(address(c), 1 ether);
        engine.configureBid(address(c), 5 ether, 100 ether, 0, 0, true);
        treasury.deposit{value: 20 ether}(address(c));
        _climbToBase(address(c));

        uint256 budget = treasury.budgetOf(address(art));
        uint256 count = vault.holdingCount();
        uint256 bid = engine.currentBid(address(art));
        uint256 aliceBefore = alice.balance;
        for (uint256 i; i < seeds.length; ++i) {
            _queue(c, seeds[i]);
        }
        for (uint256 i; i < 3; ++i) {
            c.pretend(address(engine), address(c), i + 1);
        }
        assertTrue(c.ran());
        assertEq(vault.holdingCount(), count + 3);
        assertEq(treasury.budgetOf(address(art)), budget);
        assertEq(engine.currentBid(address(art)), bid);
        assertEq(vault.heldCount(address(art)), 5);
        assertEq(raffle.raffleCount(), 0);
        assertEq(alice.balance, aliceBefore);
        for (uint256 id = 1; id <= 5; ++id) {
            assertEq(art.ownerOf(id), address(vault));
        }
        assertEq(address(treasury).balance, budget + treasury.budgetOf(address(c)) + treasury.unallocated());
        // the draw that all collections share still works
        vault.requestUnlockRound();
        randomness.fulfill(randomness.lastRequestId(), 7);
        assertEq(vault.roundSeed(), 7);
    }

    function _queue(Chaos c, uint256 s) internal {
        uint256 k = s % 12;
        address t = address(engine);
        uint256 v;
        bytes memory zero = abi.encode(uint256(0));
        bytes memory d;
        if (k == 0) {
            d = abi.encodeCall(engine.sell, (address(art), 1, 0));
        } else if (k == 1) {
            d = abi.encodeCall(engine.onERC721Received, (address(c), address(c), 1, zero));
        } else if (k == 2) {
            d = abi.encodeCall(engine.configureBid, (address(art), 50 ether, 50 ether, 0, 0, true));
        } else if (k == 3) {
            (t, d) = (address(vault), abi.encodeCall(vault.registerDeposit, (address(art), 1, 1)));
        } else if (k == 4) {
            (t, d) = (address(vault), abi.encodeCall(vault.releaseToPlayers, (5)));
        } else if (k == 5) {
            (t, v, d) = (address(vault), 1 ether, abi.encodeCall(vault.buy, (1)));
        } else if (k == 6) {
            (t, d) = (address(vault), abi.encodeCall(vault.startAuction, (2)));
        } else if (k == 7) {
            (t, v, d) = (address(treasury), 1 ether, abi.encodeCall(treasury.deposit, (address(c))));
        } else if (k == 8) {
            (t, d) = (address(treasury), _spend(c));
        } else if (k == 9) {
            (t, d) = (address(vault), abi.encodeCall(vault.unlock, (2)));
        } else if (k == 10) {
            d = abi.encodeCall(engine.onBudgetIncrease, (address(art), 40 ether));
        } else {
            (t, d) = (address(raffle), abi.encodeCall(raffle.open, (address(c), 1, 1)));
        }
        c.queue(t, v, d);
    }

    function _spend(Chaos c) internal view returns (bytes memory) {
        return abi.encodeCall(treasury.spend, (address(art), 1 ether, payable(address(c))));
    }

    /// The owner of the token is paid, whoever sends it for them. A seller that cannot take ETH keeps it.
    function test_theOwnerOfTheTokenIsPaid() public {
        vm.prank(team);
        engine.configureBid(address(art), 1 ether, 1 ether, 0, 0, true);
        treasury.deposit{value: 10 ether}(address(art));
        _climbToBase(address(art));
        art.mint(alice, 1);
        vm.prank(alice);
        art.setApprovalForAll(carol, true);
        uint256 a = alice.balance;
        uint256 c = carol.balance;
        vm.prank(carol);
        art.safeTransferFrom(alice, address(engine), 1, abi.encode(uint256(0)));
        assertEq(alice.balance - a, 1 ether);
        assertEq(carol.balance, c);

        NoEth wallet = new NoEth();
        art.mint(address(wallet), 2);
        vm.expectRevert();
        wallet.send(address(art), address(engine), 2);
        assertEq(art.ownerOf(2), address(wallet));
    }

    /// Unlocks by governance and by the draw share one weekly allowance, and relocking gives none back.
    function test_theWeeklyReleaseCapIsShared() public {
        vm.startPrank(gov);
        vault.setPlayersCollection(address(nft), false);
        engine.configureBid(address(nft), 1 ether, 1 ether, 0, 0, true);
        vm.stopPrank();
        treasury.deposit{value: 45 ether}(address(nft));
        _climbToBase(address(nft));
        for (uint256 id = 1; id <= 45; ++id) {
            _mintApproved(alice, id, address(engine));
            vm.prank(alice);
            engine.sell(address(nft), id, 0);
        }
        skip(75 days);
        _sampleFloor(2 ether, 17);
        uint256[] memory ids = new uint256[](2);
        (ids[0], ids[1]) = (1, 2);
        _drawUnlockRound(_seedPicking(ids, 50));
        assertEq(vault.releaseAllowance(address(nft)), 2); // 5% of 45
        vault.unlock(1);
        vm.startPrank(gov);
        vault.governanceUnlock(3);
        vm.expectRevert(Vault.ReleaseCapReached.selector);
        vault.governanceUnlock(4);
        vault.relock(3, block.timestamp + 1 days);
        vm.expectRevert(Vault.ReleaseCapReached.selector);
        vault.governanceUnlock(4);
        vm.stopPrank();
        vm.expectRevert(Vault.UnlockConditionsNotMet.selector);
        vault.unlock(2);
    }

    // ---------------------------------------------------------------- limits that remain

    /// The bid protects a collection's money through its other sellers. A project whose contract can stop
    /// people's transfers can shut them out and take the price it has set. The engine's header says so, and
    /// so does the app before anybody sends money: look at a collection's contract first.
    function test_limit_aContractThatStopsTransfersCanShutTheOthersOut() public {
        MockRestrictedNFT r = new MockRestrictedNFT(team);
        r.mint(bob, 1);
        r.mint(team, 2);
        vm.startPrank(team);
        r.setStrict(true);
        r.allow(address(vault), true);
        engine.configureBid(address(r), 100 ether, 100 ether, 0, 0, true);
        vm.stopPrank();
        treasury.deposit{value: 100 ether}(address(r));
        for (uint256 day; day < 5; ++day) {
            skip(1 days);
            vm.prank(bob);
            vm.expectRevert();
            r.safeTransferFrom(bob, address(engine), 1, abi.encode(uint256(0)));
        }
        vm.startPrank(team);
        r.allow(address(engine), true);
        uint256 before = team.balance;
        r.safeTransferFrom(team, address(engine), 2, abi.encode(uint256(0)));
        vm.stopPrank();
        assertEq(team.balance - before, 100 ether);
    }

    /// Fees one pays on a collection one owns outright come back through its bid. The bid makes that slow, so
    /// it cannot be done with borrowed money, but somebody with money of their own and a week gets points
    /// for free. So points must only be earned on collections with real holders, and the core deployment has
    /// neither points nor raffles.
    function test_limit_pointsAreFreeForWhoeverOwnsAWholeCollection() public {
        PointFarmer farmer = new PointFarmer(engine, marketplace, 10);
        address farmed = address(farmer.art());
        vm.prank(gov);
        marketplace.setCollectionSupport(farmed, true);
        farmer.openBid(200 ether);
        uint256 before = address(this).balance;
        farmer.trade{value: 10_000 ether}(1);
        farmer.sell(1);
        // within the transaction only the smallest price comes back: a flash loan cannot be repaid
        assertEq(treasury.budgetOf(farmed), 200 ether - 0.0001 ether);

        skip(6 days);
        farmer.trade{value: 0.01 ether}(2);
        farmer.sell(2);
        vm.prank(address(farmer));
        (bool ok,) = address(this).call{value: address(farmer).balance}("");
        assertTrue(ok);
        assertLt(before - address(this).balance, 0.001 ether); // everything is back but a crumb
        assertGt(points.pendingOf(address(farmer)) + points.pointsOf(address(farmer)), 100 * POINTS_RATE);
    }

    receive() external payable {}
}
