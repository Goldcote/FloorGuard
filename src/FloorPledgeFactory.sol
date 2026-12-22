// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FloorPledge} from "./FloorPledge.sol";
import {ITreasury, IWETH} from "./interfaces/IFloorGuard.sol";

/// @title FloorPledgeFactory
/// @notice Creates pledge addresses and keeps the list, so that anyone can check an address is a real
///         pledge and which collections have one. It has no owner and holds nothing.
contract FloorPledgeFactory {
    ITreasury public immutable treasury;
    IWETH public immutable weth;

    mapping(address => bool) public isPledge;
    /// @notice How many pledges an account has created.
    mapping(address creator => uint256) public createdBy;
    mapping(address collection => address[]) private _pledgesOf;

    event PledgeCreated(
        address indexed collection,
        address indexed project,
        address pledge,
        uint256 pledgeBps,
        uint256 lockedUntil
    );

    error NotAContract();

    constructor(ITreasury treasury_, IWETH weth_) {
        treasury = treasury_;
        weth = weth_;
    }

    /// @notice Create a pledge to `collection`, controlled by the caller. Anyone may pledge to any
    ///         collection; whether a pledge comes from the project itself shows in who controls it.
    /// @dev The address depends only on the caller, how many pledges the caller made before, and the terms.
    ///      So a transaction prepared in advance that also points royalties at the new pledge cannot be
    ///      made to point at somebody else's.
    /// @param pledgeBps Share of income that goes to the floor, in basis points.
    /// @param lockedUntil The pledge cannot be lowered before this time. Zero for no lock.
    function create(address collection, uint16 pledgeBps, uint40 lockedUntil)
        external
        returns (FloorPledge pledge)
    {
        if (collection.code.length == 0) revert NotAContract();
        bytes32 salt = keccak256(abi.encode(msg.sender, createdBy[msg.sender]++));
        pledge = new FloorPledge{salt: salt}(treasury, weth, collection, msg.sender, pledgeBps, lockedUntil);
        isPledge[address(pledge)] = true;
        _pledgesOf[collection].push(address(pledge));
        emit PledgeCreated(collection, msg.sender, address(pledge), pledgeBps, lockedUntil);
    }

    function pledgeCountOf(address collection) external view returns (uint256) {
        return _pledgesOf[collection].length;
    }

    /// @notice Up to `max` pledges to a collection, newest first, skipping the `skip` newest. In parts,
    ///         because anyone can add to the list.
    function pledgesOf(address collection, uint256 skip, uint256 max)
        external
        view
        returns (address[] memory pledges)
    {
        address[] storage all = _pledgesOf[collection];
        uint256 left = all.length > skip ? all.length - skip : 0;
        pledges = new address[](left < max ? left : max);
        for (uint256 i; i < pledges.length; ++i) {
            pledges[i] = all[left - 1 - i];
        }
    }
}
