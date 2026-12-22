// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @dev A collection that enforces royalties the way ERC-721C collections do: owners move their own
///      tokens freely, contracts may only pull them if the project has allowed them. In strict mode a
///      contract cannot send on a token it owns either, unless it is allowed. It is its own transfer
///      validator, with the two functions those collections let anyone ask.
contract MockRestrictedNFT is ERC721, Ownable {
    mapping(address => bool) public allowed;
    bool public strict;

    error OperatorNotAllowed(address operator);

    constructor(address owner_) ERC721("Restricted", "RST") Ownable(owner_) {}

    function mint(address to, uint256 tokenId) external {
        _mint(to, tokenId);
    }

    function allow(address operator, bool ok) external onlyOwner {
        allowed[operator] = ok;
    }

    function setStrict(bool on) external onlyOwner {
        strict = on;
    }

    function getTransferValidator() external view returns (address) {
        return address(this);
    }

    function validateTransfer(address caller, address from, address) public view {
        bool ownMove = caller == from && (!strict || caller.code.length == 0);
        if (!ownMove && !allowed[caller]) revert OperatorNotAllowed(caller);
    }

    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        address from = _ownerOf(tokenId);
        if (from != address(0)) validateTransfer(msg.sender, from, to);
        return super._update(to, tokenId, auth);
    }
}
