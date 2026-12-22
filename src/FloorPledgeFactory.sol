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
    mapping(address collection => address[]) private _pledgesOf;
    mapping(address creator => address[]) private _pledgesBy;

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
        bytes32 salt = keccak256(abi.encode(msg.sender, _pledgesBy[msg.sender].length));
        pledge = new FloorPledge{salt: salt}(treasury, weth, collection, msg.sender, pledgeBps, lockedUntil);
        isPledge[address(pledge)] = true;
        _pledgesOf[collection].push(address(pledge));
        _pledgesBy[msg.sender].push(address(pledge));
        emit PledgeCreated(collection, msg.sender, address(pledge), pledgeBps, lockedUntil);
    }

    /// @notice How many pledges there are to a collection.
    function pledgeCountOf(address collection) external view returns (uint256) {
        return _pledgesOf[collection].length;
    }

    /// @notice Up to `max` pledges to a collection, newest first, skipping the `skip` newest. In parts,
    ///         because anyone can add to the list. To find a project's own pledge among them, use
    ///         `pledgesBy`: nobody else can add to that list.
    function pledgesOf(address collection, uint256 skip, uint256 max)
        external
        view
        returns (address[] memory)
    {
        return _newest(_pledgesOf[collection], skip, max);
    }

    /// @notice How many pledges an account has created, to any collection.
    function pledgeCountBy(address creator) external view returns (uint256) {
        return _pledgesBy[creator].length;
    }

    /// @notice Up to `max` pledges an account has created, to any collection, newest first, skipping the
    ///         `skip` newest. Who controls one now may be somebody else: that is its `project()`.
    function pledgesBy(address creator, uint256 skip, uint256 max) external view returns (address[] memory) {
        return _newest(_pledgesBy[creator], skip, max);
    }

    function _newest(address[] storage all, uint256 skip, uint256 max)
        private
        view
        returns (address[] memory pledges)
    {
        uint256 left = all.length > skip ? all.length - skip : 0;
        pledges = new address[](left < max ? left : max);
        for (uint256 i; i < pledges.length; ++i) {
            pledges[i] = all[left - 1 - i];
        }
    }
}
