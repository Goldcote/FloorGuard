// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Base} from "./Base.t.sol";
import {BuybackEngine} from "../src/BuybackEngine.sol";
import {Treasury} from "../src/Treasury.sol";
import {Vault} from "../src/Vault.sol";
import {VaultRaffle} from "../src/VaultRaffle.sol";
import {IVaultRaffle, IRandomnessProvider} from "../src/interfaces/IFloorGuard.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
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

    /// The team's bid with `money` behind it, standing at `base`.
    function _open(uint128 base, uint128 cap, uint256 money) internal {
        vm.prank(team);
        engine.configureBid(address(art), base, cap, 1_000, 1_500, true);
        if (money != 0) treasury.deposit{value: money}(address(art));
        _climbToBase(address(art));
    }

    // ---------------------------------------------------------------- self-service

    /// The owner of an NFT contract opens and runs its bid without asking anyone.
    function test_theCollectionOwnerOpensItsOwnBid() public {
        assertTrue(engine.isSteward(address(art), team));
        assertFalse(engine.isSteward(address(art), alice));
        _open(1 ether, 3 ether, 10 ether);
        assertEq(engine.currentBid(address(art)), 1 ether);
        vm.prank(team);
        vault.setMinReserve(address(art), 2 ether);
        assertEq(vault.minReserveOf(address(art)), 2 ether);
    }

    /// A steward can keep auctions of its collection expensive, but not impossible.
    function test_theReserveHasALimit() public {
        _open(1 ether, 3 ether, 10 ether);
        art.mint(alice, 1);
        vm.prank(alice);
        art.safeTransferFrom(alice, address(engine), 1, abi.encode(uint256(0)));
        uint256 highest = vault.MAX_MIN_RESERVE();
        vm.startPrank(team);
        vm.expectRevert(Vault.InvalidPrices.selector);
        vault.setMinReserve(address(art), highest + 1);
        vault.setMinReserve(address(art), highest);
        vm.stopPrank();
        vm.startPrank(gov);
        vault.governanceUnlock(1);
        vault.startAuction(1); // the owner can still lower the reserve, or leave with an exit auction
        vm.stopPrank();
    }

    function test_strangersCannotRunABid() public {
        vm.startPrank(alice);
        vm.expectRevert(BuybackEngine.NotSteward.selector);
        engine.configureBid(address(art), 1 ether, 1 ether, 0, 0, true);
        vm.expectRevert(Vault.NotSteward.selector);
        vault.setMinReserve(address(art), 1);
        vm.expectRevert();
        engine.appointSteward(address(art), alice);
        vm.stopPrank();
    }

    /// Stewardship follows the NFT contract: a new owner has it, the old one loses it.
    function test_stewardshipFollowsTheContractsOwner() public {
        _open(1 ether, 3 ether, 0);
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

    // ---------------------------------------------------------------- selling by sending

    /// A collection that stops contracts from pulling tokens: `sell` cannot work, sending does.
    function test_sellBySending_worksWhereContractsMayNotPull() public {
        _open(1 ether, 3 ether, 10 ether);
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
        _open(1 ether, 3 ether, 10 ether);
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
        skip(1 days);
        uint256 price = vault.auctionPrice(1);
        vm.prank(bob);
        vault.buy{value: price}(1);
        assertEq(art.ownerOf(1), bob);
    }

    function test_sellBySending_respectsTheMinimum_andRefusesAccidents() public {
        _open(1 ether, 3 ether, 10 ether);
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

        // minting straight into the bid would pay nobody for a token that was never sold
        vm.prank(address(art));
        vm.expectRevert(BuybackEngine.MinPriceRequired.selector);
        engine.onERC721Received(address(this), address(0), 2, abi.encode(uint256(0)));
    }

    /// A contract that lies about its tokens reaches only its own bid and its own money.
    function test_aLyingCollectionReachesOnlyItsOwnBudget() public {
        _open(1 ether, 3 ether, 10 ether);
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

    /// Third review, finding 3. While no raffle is named, the owner could name a contract of their own and
    /// take NFTs through it, in public and at the weekly pace. An owner can give that up for good; from then
    /// on NFTs leave only by public auction, whoever the owner is.
    function test_withoutARaffleForGoodPublicAuctionsAreTheOnlyWayOut() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vault.renounceRaffle();
        vm.startPrank(gov);
        vm.expectRevert(Vault.AlreadySet.selector); // too late, there is one
        vault.renounceRaffle();

        Treasury t = new Treasury(gov);
        Vault v = new Vault(gov, t, pushOracle);
        BuybackEngine e = new BuybackEngine(gov, t, v);
        t.setSpender(address(e));
        v.setEngine(address(e));
        assertFalse(v.raffleRenounced());
        v.renounceRaffle();
        assertTrue(v.raffleRenounced());
        vm.expectRevert(Vault.AlreadySet.selector);
        v.renounceRaffle();
        vm.expectRevert(Vault.AlreadySet.selector);
        v.setRaffle(IVaultRaffle(address(raffle)));

        // the owner switches on everything that sends NFTs to a raffle
        v.setPlayersCollection(address(nft), true);
        v.setPlayersShare(5_000);
        vm.deal(gov, 10 ether);
        t.deposit{value: 10 ether}(address(nft));
        e.configureBid(address(nft), 1 ether, 1 ether, 0, 0, true);
        vm.stopPrank();
        skip(4 days);
        for (uint256 id = 1; id <= 4; ++id) {
            nft.mint(alice, id);
            vm.prank(alice);
            nft.safeTransferFrom(alice, address(e), id, abi.encode(uint256(1 ether)));
            assertFalse(v.isPlayersHolding(id)); // nothing is set aside for a raffle that cannot come
        }
        vm.startPrank(gov);
        v.governanceUnlock(1);
        vm.expectRevert(); // there is nowhere to send it
        v.sendToRaffle(1);
        vm.expectRevert(Vault.NotForPlayers.selector);
        v.releaseToPlayers(1);
        assertEq(nft.ownerOf(1), address(v));

        v.startAuction(1); // open to everybody, a day ahead, from 16 times what it cost
        vm.stopPrank();
        uint256 opening = v.auctionPrice(1);
        assertGe(opening, 16 ether);
        skip(1 days);
        vm.deal(bob, opening);
        vm.prank(bob);
        v.buy{value: opening}(1);
        assertEq(nft.ownerOf(1), bob);
    }

    /// Even governance can only let NFTs out at the weekly pace.
    function test_governanceCannotEmptyTheVault() public {
        _open(1 ether, 3 ether, 50 ether);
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
        _open(1 ether, 3 ether, 50 ether);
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
