// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Treasury} from "../src/Treasury.sol";
import {BuybackEngine} from "../src/BuybackEngine.sol";
import {Vault} from "../src/Vault.sol";
import {SalesFloorOracle} from "../src/oracles/SalesFloorOracle.sol";
import {MockNFT} from "./mocks/MockNFT.sol";
import {MockRandomness} from "./mocks/MockRandomness.sol";

/// What a first launch would contain: no marketplace, no raffle, no players' share. The only sales the
/// vault then hears of are those into the bid itself. These tests ask whether a collection with few of
/// them still lets its tokens go by the daily draw, or only by the owner's hand.
contract CoreReleaseTest is Test {
    address internal gov = makeAddr("gov");
    address internal holder = makeAddr("holder");
    address internal buyer = makeAddr("buyer");

    Treasury internal treasury;
    SalesFloorOracle internal oracle;
    Vault internal vault;
    BuybackEngine internal engine;
    MockRandomness internal randomness;
    MockNFT internal nft;

    uint256 internal floor = 1 ether; // what the cheapest holder accepts
    uint256 internal bought;
    uint256 internal unlocked;
    uint256 internal auctioned;

    function setUp() public {
        vm.warp(1_760_000_000);
        randomness = new MockRandomness();
        nft = new MockNFT();
        vm.startPrank(gov);
        treasury = new Treasury(gov);
        oracle = new SalesFloorOracle(gov);
        vault = new Vault(gov, treasury, oracle);
        engine = new BuybackEngine(gov, treasury, vault);
        treasury.setSpender(address(engine));
        vault.setEngine(address(engine));
        vault.renounceRaffle();
        vault.setRandomness(randomness);
        engine.setSaleRecorder(oracle);
        oracle.setReporter(address(engine), true);
        engine.configureBid(address(nft), 1 ether, 3 ether, 1_000, 1_500, true);
        vm.stopPrank();
        vm.deal(buyer, 1_000 ether);
    }

    /// A quarter of a day: royalties arrive, and whoever has something to do does it. Everything here is
    /// open to everybody.
    function _quarterDay(uint256 income) internal {
        skip(6 hours);
        treasury.deposit{value: income}(address(nft));
        if (engine.currentBid(address(nft)) >= floor) {
            uint256 tokenId = ++bought;
            nft.mint(holder, tokenId);
            vm.startPrank(holder);
            nft.approve(address(engine), tokenId);
            engine.sell(address(nft), tokenId, floor);
            vm.stopPrank();
        }
        try vault.sampleFloor(address(nft)) {} catch {}
        uint256 count = vault.holdingCount();
        if (count != 0) {
            try vault.requestUnlockRound() {
                randomness.fulfill(
                    randomness.lastRequestId(), uint256(keccak256(abi.encode(block.timestamp)))
                );
            } catch {}
        }
        for (uint256 id = 1; id <= count; ++id) {
            (,,,,,, Vault.Status status) = vault.holdings(id);
            if (status == Vault.Status.Locked && vault.canUnlock(id)) {
                vault.unlock(id);
                ++unlocked;
            } else if (status == Vault.Status.Unlocked) {
                try vault.startAuction(id) {} catch {} // the owner has a month to do something else
            } else if (status == Vault.Status.Auction && vault.auctionPrice(id) <= floor * 105 / 100) {
                uint256 price = vault.auctionPrice(id);
                uint256 budget = treasury.budgetOf(address(nft));
                vm.prank(buyer);
                vault.buy{value: price}(id);
                assertEq(treasury.budgetOf(address(nft)), budget + price, "the proceeds buy the next one");
                ++auctioned;
            }
        }
    }

    /// Runs `length` days in which the royalties are worth one token every `daysPerToken` days.
    function _run(uint256 length, uint256 daysPerToken) internal {
        for (uint256 i; i < length * 4; ++i) {
            _quarterDay(floor / (daysPerToken * 4));
        }
    }

    function test_oneSaleEveryTenDaysIsEnoughForTheDraw() public {
        _run(60, 10);
        (bool usable,) = vault.medianFloor(address(nft));
        assertTrue(usable, "a month's median, from the bid's own purchases");
        floor = 1.4 ether; // the market rises, so what was bought is worth letting go
        _run(200, 10);
        assertGt(unlocked, 3, "unlocked by the draw, without the owner");
        assertGt(auctioned, 3, "and sold in public");
        assertEq(address(vault.raffle()), address(0));
    }

    function test_oneSaleEveryThreeWeeksIsNot() public {
        _run(60, 21);
        floor = 1.4 ether;
        _run(200, 21);
        (bool usable,) = vault.medianFloor(address(nft));
        assertFalse(usable);
        assertGt(bought, 10);
        assertEq(unlocked, 0, "stays locked");

        // only the owner can let one go, in public and within the weekly limit
        vm.startPrank(gov);
        vault.governanceUnlock(1);
        vm.expectRevert();
        vault.governanceUnlock(2);
        vm.stopPrank();
    }

    /// With the engine as the only reporter nobody can push the readings up: a sale is recorded at the
    /// price of the bid, and nobody can raise that. Pushing them down costs a token each time.
    function test_theReadingsAreThePricesOfTheBid() public {
        _run(60, 10);
        (uint256 reading,) = oracle.floorPrice(address(nft));
        assertGe(reading, floor);
        assertLe(reading, floor * 105 / 100);
        vm.expectRevert(SalesFloorOracle.NotReporter.selector);
        oracle.recordSale(address(nft), 100 ether);
    }
}
