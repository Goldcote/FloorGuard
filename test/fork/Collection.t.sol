// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {Treasury} from "../../src/Treasury.sol";
import {BuybackEngine} from "../../src/BuybackEngine.sol";
import {Vault} from "../../src/Vault.sol";
import {SalesFloorOracle} from "../../src/oracles/SalesFloorOracle.sol";
import {ITransferValidator} from "./Mainnet.t.sol";

/// @notice Does FloorGuard work with a given collection? Takes a real token of it, on a copy of Ethereum
///         mainnet, through the whole life of a purchase: sold into the bid, locked in the Vault,
///         released, auctioned, and out to a new owner. Skipped unless both variables are set:
///
///             MAINNET_RPC_URL=<url> COLLECTION=<address> forge test --match-path test/fork/Collection.t.sol -vv
///
///         Prints one of
///           sell    holders press Sell: approve and sell, as on any marketplace
///           send    contracts may not pull tokens, so holders send theirs to the engine instead
///           ask     nothing gets in or out until the project puts two FloorGuard addresses on the
///                   collection's allow-list, which this test then does and proves enough
///           locked  no holder can move a token at the moment: the project has stopped all transfers
///           no      tokens move, but not to FloorGuard, not even after the project's step
///
///         Set BLOCK to pin a block, and TOKEN_ID to start the search for a token at another number.
contract CollectionForkTest is Test {
    ITransferValidator internal constant VALIDATOR =
        ITransferValidator(0x721C008fdff27BF06E7E123956E2Fe03B63342e3);

    address internal gov = makeAddr("gov");
    IERC721 internal nft;
    Treasury internal treasury;
    Vault internal vault;
    BuybackEngine internal engine;

    function setUp() public {
        string memory url = vm.envOr("MAINNET_RPC_URL", string(""));
        nft = IERC721(vm.envOr("COLLECTION", address(0)));
        if (bytes(url).length == 0 || address(nft) == address(0)) {
            vm.skip(true);
            return;
        }
        uint256 pinned = vm.envOr("BLOCK", uint256(0));
        if (pinned == 0) vm.createSelectFork(url);
        else vm.createSelectFork(url, pinned);

        vm.startPrank(gov);
        treasury = new Treasury(gov);
        vault = new Vault(gov, treasury, new SalesFloorOracle(gov));
        engine = new BuybackEngine(gov, treasury, vault);
        treasury.setSpender(address(engine));
        vault.setEngine(address(engine));
        engine.configureBid(address(nft), 1 ether, 2 ether, 1_000, 1_500, true);
        vm.stopPrank();
        vm.deal(address(this), 1 ether);
        treasury.deposit{value: 1 ether}(address(nft));
        skip(4 days); // the bid has climbed to its base
        assertEq(engine.currentBid(address(nft)), 1 ether);
    }

    function test_worksWithCollection() public {
        (address holder, uint256 tokenId, bool moves) = _tokenInAWallet();
        string memory verdict = _verdict(holder, tokenId, moves);
        console2.log(string.concat("COLLECTION|", vm.toString(address(nft)), "|", verdict));
    }

    function _verdict(address holder, uint256 tokenId, bool moves) internal returns (string memory) {
        uint256 start = vm.snapshotState();
        if (_sellByApproval(holder, tokenId) && _leavesTheVault(tokenId)) return "sell";
        vm.revertToState(start);
        if (_sellBySending(holder, tokenId) && _leavesTheVault(tokenId)) return "send";
        vm.revertToState(start);
        if (_projectAllowsFloorGuard() && _sellBySending(holder, tokenId) && _leavesTheVault(tokenId)) {
            return "ask";
        }
        return moves ? "no" : "locked";
    }

    function _sellByApproval(address holder, uint256 tokenId) internal returns (bool ok) {
        vm.startPrank(holder);
        (ok,) = address(nft).call(abi.encodeCall(IERC721.approve, (address(engine), tokenId)));
        if (ok) (ok,) = address(engine).call(abi.encodeCall(BuybackEngine.sell, (address(nft), tokenId, 0)));
        vm.stopPrank();
    }

    function _sellBySending(address holder, uint256 tokenId) internal returns (bool ok) {
        bytes memory data = abi.encodeWithSignature(
            "safeTransferFrom(address,address,uint256,bytes)",
            holder,
            address(engine),
            tokenId,
            abi.encode(uint256(0))
        );
        vm.prank(holder);
        (ok,) = address(nft).call(data);
    }

    /// @dev What the project would do on its side: a copy of its present list with the engine and the
    ///      Vault added. The validator takes the collection itself for its owner, which saves looking up
    ///      who that is.
    function _projectAllowsFloorGuard() internal returns (bool ok) {
        (bool says, bytes memory answer) =
            address(nft).staticcall(abi.encodeWithSignature("getTransferValidator()"));
        if (says && answer.length == 32 && abi.decode(answer, (address)) != address(VALIDATOR)) {
            console2.log("its list is kept by another validator, which this test cannot edit:");
            console2.log(abi.decode(answer, (address)));
            return false;
        }
        (, uint48 list,,,,) = VALIDATOR.getCollectionSecurityPolicy(address(nft));
        address[] memory floorGuard = new address[](2);
        floorGuard[0] = address(engine);
        floorGuard[1] = address(vault);
        vm.startPrank(address(nft));
        uint48 copy = VALIDATOR.createListCopy("with FloorGuard", list);
        VALIDATOR.addAccountsToList(copy, 1, floorGuard);
        (ok,) = address(VALIDATOR)
            .call(abi.encodeCall(ITransferValidator.applyListToCollection, (address(nft), copy)));
        vm.stopPrank();
    }

    /// @dev Released by governance, auctioned, and bought by an ordinary wallet.
    function _leavesTheVault(uint256 tokenId) internal returns (bool ok) {
        if (nft.ownerOf(tokenId) != address(vault)) return false;
        vm.startPrank(gov);
        vault.governanceUnlock(1);
        vault.startAuction(1);
        vm.stopPrank();
        skip(5 days);
        address buyer = makeAddr("buyer");
        uint256 price = vault.auctionPrice(1);
        vm.deal(buyer, price);
        vm.prank(buyer);
        (ok,) = address(vault).call{value: price}(abi.encodeCall(Vault.buy, (1)));
        ok = ok && nft.ownerOf(tokenId) == buyer;
    }

    /// @dev A token that an ordinary wallet (no code at the address) holds and can move. An owner may have
    ///      locked theirs, by staking it for example, which says nothing about the collection. Where none of
    ///      the first fifty can be moved, the collection is tried with the first.
    function _tokenInAWallet() internal returns (address holder, uint256 tokenId, bool moves) {
        uint256 id = vm.envOr("TOKEN_ID", uint256(1));
        uint256 tried;
        for (uint256 last = id + 400; id < last && tried < 50; ++id) {
            try nft.ownerOf(id) returns (address owner) {
                if (owner.code.length != 0 || uint160(owner) <= 0xffff) continue;
                if (_canMove(owner, id)) return (owner, id, true);
                if (tried++ == 0) (holder, tokenId) = (owner, id);
            } catch {}
        }
        require(holder != address(0), "no token found in an ordinary wallet: set TOKEN_ID");
    }

    function _canMove(address owner, uint256 tokenId) internal returns (bool ok) {
        uint256 start = vm.snapshotState();
        vm.prank(owner);
        (ok,) = address(nft).call(abi.encodeCall(IERC721.transferFrom, (owner, makeAddr("friend"), tokenId)));
        vm.revertToState(start);
    }
}
