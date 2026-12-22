// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {TestCollection} from "../src/testnet/TestCollection.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

contract TestCollectionTest is Test {
    TestCollection internal nft = new TestCollection(address(this));
    address internal alice = makeAddr("alice");

    function test_anyoneMintsAFewForFree() public {
        vm.startPrank(alice);
        nft.mint(5);
        nft.mint(3);
        assertEq(nft.balanceOf(alice), 8);
        assertEq(nft.ownerOf(8), alice);
        vm.expectRevert(TestCollection.MintLimit.selector);
        nft.mint(3); // eleven
        vm.expectRevert(TestCollection.MintLimit.selector);
        nft.mint(0);
        vm.expectRevert(TestCollection.MintLimit.selector);
        nft.mint(type(uint256).max);
        nft.mint(2);
        vm.stopPrank();
        assertEq(nft.totalSupply(), 10);
    }

    function test_royaltiesAreTheOwners() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        nft.setRoyalty(alice, 500);
        nft.setRoyalty(alice, 500);
        (address to, uint256 amount) = nft.royaltyInfo(1, 1 ether);
        assertEq(to, alice);
        assertEq(amount, 0.05 ether);
        assertTrue(nft.supportsInterface(0x2a55205a) && nft.supportsInterface(0x80ac58cd));
    }

    function test_drawsItself() public {
        nft.mint(1);
        string memory uri = nft.tokenURI(1);
        assertEq(_head(uri, 29), "data:application/json;base64,");
        vm.expectRevert();
        nft.tokenURI(2);
    }

    function _head(string memory s, uint256 n) private pure returns (string memory) {
        bytes memory out = new bytes(n);
        for (uint256 i; i < n; ++i) {
            out[i] = bytes(s)[i];
        }
        return string(out);
    }
}
