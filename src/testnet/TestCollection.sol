// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC721Enumerable} from "@openzeppelin/contracts/token/ERC721/extensions/ERC721Enumerable.sol";
import {ERC2981} from "@openzeppelin/contracts/token/common/ERC2981.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

/// @title TestCollection
/// @notice A free collection for trying FloorGuard on a test network. Anyone can mint a few and sell
///         them into the bid. It has no value and is never deployed on a real network. It can list a
///         holder's tiles (ERC721Enumerable), so the app shows them instead of asking for a number.
contract TestCollection is ERC721Enumerable, ERC2981, Ownable {
    using Strings for uint256;

    uint256 public constant MAX_PER_WALLET = 10;
    uint256 public constant MAX_PER_MINT = 5;

    mapping(address => uint256) public mintedBy;

    error MintLimit();

    constructor(address owner_) ERC721("FloorGuard Test Tiles", "TILE") Ownable(owner_) {}

    /// @notice Mint up to five free test tiles, ten per wallet.
    function mint(uint256 amount) external {
        if (amount == 0 || amount > MAX_PER_MINT || mintedBy[msg.sender] + amount > MAX_PER_WALLET) {
            revert MintLimit();
        }
        mintedBy[msg.sender] += amount;
        uint256 next = totalSupply(); // tiles are never burned, so the supply is the last number given
        for (uint256 i = 1; i <= amount; ++i) {
            _mint(msg.sender, next + i);
        }
    }

    /// @notice Where royalties go and how much, in basis points of the price.
    function setRoyalty(address receiver, uint96 royaltyBps) external onlyOwner {
        _setDefaultRoyalty(receiver, royaltyBps);
    }

    /// @notice Drawn on chain: a tile whose colours come from its number.
    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        uint256 seed = uint256(keccak256(abi.encode(tokenId)));
        string memory a = string.concat("hsl(", (seed % 360).toString(), ",70%,58%)");
        string memory b = string.concat("hsl(", ((seed >> 16) % 360).toString(), ",65%,30%)");
        string memory svg = string.concat(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="',
            b,
            '"/><rect x="14" y="14" width="72" height="72" rx="14" fill="',
            a,
            '"/><text x="50" y="59" font-family="sans-serif" font-size="24" font-weight="700" text-anchor="middle" fill="',
            b,
            '">',
            tokenId.toString(),
            "</text></svg>"
        );
        string memory json = string.concat(
            '{"name":"Test Tile ',
            tokenId.toString(),
            '","description":"A free tile for trying FloorGuard on a test network. No value.","image":"data:image/svg+xml;base64,',
            Base64.encode(bytes(svg)),
            '"}'
        );
        return string.concat("data:application/json;base64,", Base64.encode(bytes(json)));
    }

    function supportsInterface(bytes4 id) public view override(ERC721Enumerable, ERC2981) returns (bool) {
        return super.supportsInterface(id);
    }
}
