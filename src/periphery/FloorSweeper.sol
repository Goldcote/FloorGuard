// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {IWETH} from "../interfaces/IFloorGuard.sol";

/// @notice A lender of ETH for one transaction, as Morpho Blue offers it: no fee, repaid by approval.
interface IFlashLender {
    function flashLoan(address token, uint256 assets, bytes calldata data) external;
}

/// @title FloorSweeper
/// @notice Buys an NFT where it is listed and sells it into FloorGuard's bid in the same transaction.
///         This is how the bid reaches OpenSea and every other marketplace: as soon as it stands above
///         the cheapest listing, anyone can press the button and keep the difference. The caller needs
///         no capital beyond gas when a flash lender is set.
/// @dev Keeps nothing for anybody and has no owner. `market` and `data` are whatever the caller says, so
///      nobody should ever approve this contract, and anything an order delivers besides the one NFT and
///      its change is there for the next caller to take.
contract FloorSweeper is IERC721Receiver, ReentrancyGuard {
    address public immutable engine;
    IWETH public immutable weth;
    /// @notice Zero on networks without one; the caller then sends the purchase price along.
    IFlashLender public immutable lender;

    struct Purchase {
        address collection;
        uint256 tokenId;
        address market; // the marketplace contract to call
        uint256 cost; // ETH to send with the call, fees and royalties included
        bytes data; // the marketplace call, with this contract as the recipient of the NFT
    }

    event Swept(
        address indexed collection,
        uint256 indexed tokenId,
        address indexed caller,
        uint256 cost,
        uint256 profit
    );

    error NotReceived();
    error MoreThanOneNft();
    error NoLender();
    error NotLender();
    error Unprofitable(uint256 profit, uint256 minProfit);
    error TransferFailed();

    constructor(address engine_, IWETH weth_, IFlashLender lender_) {
        engine = engine_;
        weth = weth_;
        lender = lender_;
    }

    receive() external payable {}

    /// @notice Buy, sell into the bid, and send what is left to the caller. ETH sent along is used
    ///         first and returned; anything missing is borrowed for the transaction.
    /// @param minProfit Reverts if less than this is left over.
    function sweep(Purchase calldata p, uint256 minProfit)
        external
        payable
        nonReentrant
        returns (uint256 profit)
    {
        if (p.cost > msg.value) {
            if (address(lender) == address(0)) revert NoLender();
            lender.flashLoan(address(weth), p.cost - msg.value, abi.encode(p));
        } else {
            _buyAndSell(p);
        }
        uint256 left = address(this).balance;
        profit = left > msg.value ? left - msg.value : 0;
        if (left < msg.value + minProfit) revert Unprofitable(profit, minProfit);
        emit Swept(p.collection, p.tokenId, msg.sender, p.cost, profit);
        (bool ok,) = msg.sender.call{value: left}("");
        if (!ok) revert TransferFailed();
    }

    /// @dev Called by the lender with the borrowed WETH already here. Only this contract ever asks for a
    ///      loan, and only from inside `sweep`, so no other check is needed than who is calling.
    function onMorphoFlashLoan(uint256 assets, bytes calldata data) external {
        if (msg.sender != address(lender)) revert NotLender();
        weth.withdraw(assets);
        _buyAndSell(abi.decode(data, (Purchase)));
        weth.deposit{value: assets}();
        weth.approve(address(lender), assets);
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }

    function _buyAndSell(Purchase memory p) private {
        uint256 held = IERC721(p.collection).balanceOf(address(this));
        (bool ok, bytes memory reason) = p.market.call{value: p.cost}(p.data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(reason, 32), mload(reason))
            }
        }
        if (IERC721(p.collection).ownerOf(p.tokenId) != address(this)) revert NotReceived();
        // Sold by sending it: collections that enforce royalties let owners move their own tokens but
        // stop contracts from pulling them. The profit check in `sweep` is the price protection.
        IERC721(p.collection).safeTransferFrom(address(this), engine, p.tokenId, abi.encode(uint256(0)));
        // an order for a bundle would leave the rest of it here
        if (IERC721(p.collection).balanceOf(address(this)) > held) revert MoreThanOneNft();
    }
}
