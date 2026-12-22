// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {ITreasury, IWETH} from "./interfaces/IFloorGuard.sol";

/// @title FloorPledge
/// @notice An address that turns income from anywhere into floor bids. A project sets it as the payout
///         address for creator earnings on OpenSea or any other marketplace, or as the place its mint
///         proceeds go. Of all the ETH and wrapped ETH that arrives, the pledged share joins the
///         collection's buyback budget and the rest goes on to the project.
///
///         The pledge can be raised at any time. Lowering it takes `NOTICE_PERIOD`, is announced on chain
///         and never touches what arrived before, and a project can lock its pledge until a date, or
///         forever. Other tokens that end up here go to the project whole.
/// @dev Each pledge is a contract of its own, not a proxy, so that receiving ETH costs next to nothing:
///      a mint contract that pays out with `transfer` and its 2,300 gas can still pay it.
///      The pledge binds what arrives here. It cannot stop a project from pointing its marketplace
///      earnings somewhere else, which anyone can see from the sales that follow.
contract FloorPledge is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant BPS = 10_000;
    /// @notice A lower pledge takes effect this long after it is announced.
    uint256 public constant NOTICE_PERIOD = 30 days;
    /// @dev Enough for a multisig or a splitter to accept ETH, and a limit on what it can waste.
    uint256 private constant PROJECT_CALL_GAS = 100_000;

    ITreasury public immutable treasury;
    IWETH public immutable weth;
    /// @notice The collection whose floor the pledge buys.
    address public immutable collection;

    /// @notice Receives the part that is not pledged and controls the pledge.
    address public project;
    address public pendingProject;

    /// @notice The share that goes to the floor, in basis points. Everything waiting here is split by it.
    uint16 public pledgeBps;
    /// @notice An announced lower pledge and the earliest time it can take effect. It does so with the
    ///         first `flush` after that time, for what arrives from then on. Zero time: nothing announced.
    uint16 public nextPledgeBps;
    uint40 public nextPledgeAt;
    /// @notice The pledge cannot be lowered before this time.
    uint40 public lockedUntil;

    /// @notice The project's share that could not be delivered yet.
    uint256 public owedToProject;
    /// @notice Everything ever sent to the floor and to the project, in wei.
    uint256 public totalToFloor;
    uint256 public totalToProject;

    event Flushed(uint256 toFloor, uint256 toProject);
    event PledgeSet(uint256 pledgeBps);
    event PledgeLoweringAnnounced(uint256 pledgeBps, uint256 effectiveAt);
    event PledgeLocked(uint256 until);
    event ProjectTransferStarted(address indexed from, address indexed to);
    event ProjectTransferred(address indexed from, address indexed to);

    error NotProject();
    error InvalidPledge();
    error InvalidLock();
    error Locked(uint256 until);
    error WethIsPledged();
    error NothingOwed();
    error TransferFailed();
    error ZeroAddress();

    modifier onlyProject() {
        if (msg.sender != project) revert NotProject();
        _;
    }

    /// @dev Wrapped ETH is income and leaves only through `flush`. An ERC-721 and an ERC-20 transfer look
    ///      the same from outside, and WETH lets a holder move its own balance without an approval, so
    ///      every function that moves a token has to check this.
    modifier notWeth(address token) {
        if (token == address(weth)) revert WethIsPledged();
        _;
    }

    constructor(
        ITreasury treasury_,
        IWETH weth_,
        address collection_,
        address project_,
        uint16 pledgeBps_,
        uint40 lockedUntil_
    ) {
        if (pledgeBps_ == 0 || pledgeBps_ > BPS) revert InvalidPledge();
        if (collection_ == address(0) || project_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
        weth = weth_;
        collection = collection_;
        project = project_;
        pledgeBps = pledgeBps_;
        lockedUntil = lockedUntil_;
        emit PledgeSet(pledgeBps_);
        if (lockedUntil_ != 0) emit PledgeLocked(lockedUntil_);
    }

    /// @dev Nothing happens here on purpose: a marketplace must never fail to pay because of us.
    receive() external payable {}

    // ------------------------------------------------------------------ splitting

    /// @notice What `flush` would send to the floor and to the project if it were called now.
    function pending() external view returns (uint256 toFloor, uint256 toProject) {
        uint256 amount = address(this).balance - owedToProject + weth.balanceOf(address(this))
            + treasury.owedTo(address(this));
        toFloor = amount * pledgeBps / BPS;
        toProject = amount - toFloor + owedToProject;
    }

    /// @notice Split everything that has arrived: the pledged share to the collection's buyback budget,
    ///         the rest to the project. Anyone may call. An announced lower pledge whose notice is over
    ///         takes effect at the end, so it never applies to what is split here.
    function flush() public nonReentrant returns (uint256 toFloor, uint256 toProject) {
        uint256 wrapped = weth.balanceOf(address(this));
        if (wrapped != 0) weth.withdraw(wrapped);
        // a pledge can also be named as the recipient of a project's share of FloorGuard's own fees
        if (treasury.owedTo(address(this)) != 0) treasury.claimProjectShare();

        uint256 amount = address(this).balance - owedToProject;
        if (amount != 0) {
            toFloor = amount * pledgeBps / BPS;
            toProject = amount - toFloor;
            totalToFloor += toFloor;
            totalToProject += toProject;
            owedToProject += toProject;
            emit Flushed(toFloor, toProject);
            if (toFloor != 0) treasury.deposit{value: toFloor}(collection);
        }
        if (nextPledgeAt != 0 && block.timestamp >= nextPledgeAt) {
            pledgeBps = nextPledgeBps;
            _clearNext();
            emit PledgeSet(pledgeBps);
        }

        uint256 owed = owedToProject;
        if (owed != 0) {
            owedToProject = 0;
            // A project that cannot take ETH must not hold up the floor's share; it can `withdraw`.
            (bool paid,) = project.call{value: owed, gas: PROJECT_CALL_GAS}("");
            if (!paid) owedToProject = owed;
        }
    }

    /// @notice Fetch earnings that a marketplace holds for this address in a wrapper of its own instead of
    ///         sending them, as Blur's pool does for accepted bids. Anyone may call. What arrives is income
    ///         like any other and is split by the next `flush`.
    function unwrap(IWETH wrapper) external nonReentrant {
        wrapper.withdraw(wrapper.balanceOf(address(this)));
    }

    // ------------------------------------------------------------------ the pledge

    /// @notice Set the pledge. A higher one applies at once, a lower one can be announced once
    ///         `lockedUntil` has passed and applies after `NOTICE_PERIOD`. Setting it to its current value
    ///         takes back an announced lowering.
    function setPledge(uint16 pledgeBps_) external onlyProject {
        if (pledgeBps_ > BPS) revert InvalidPledge();
        flush(); // what is already here is split under the pledge it arrived under
        if (pledgeBps_ >= pledgeBps) {
            pledgeBps = pledgeBps_;
            _clearNext();
            emit PledgeSet(pledgeBps_);
        } else {
            if (block.timestamp < lockedUntil) revert Locked(lockedUntil);
            nextPledgeBps = pledgeBps_;
            nextPledgeAt = uint40(block.timestamp + NOTICE_PERIOD);
            emit PledgeLoweringAnnounced(pledgeBps_, nextPledgeAt);
        }
    }

    /// @notice Promise not to lower the pledge before `until`. It can be extended, never shortened, and
    ///         takes back an announced lowering whose notice is not over. `type(uint40).max` is forever.
    function lockPledge(uint40 until) external onlyProject {
        if (until <= block.timestamp || until <= lockedUntil) revert InvalidLock();
        flush();
        _clearNext();
        lockedUntil = until;
        emit PledgeLocked(until);
    }

    // ------------------------------------------------------------------ the project

    /// @notice Hand the project's side to another account, which has to accept.
    function transferProject(address to) external onlyProject {
        pendingProject = to;
        emit ProjectTransferStarted(msg.sender, to);
    }

    function acceptProject() external {
        if (msg.sender != pendingProject) revert NotProject();
        emit ProjectTransferred(project, msg.sender);
        project = msg.sender;
        pendingProject = address(0);
    }

    /// @notice Collect the project's share at another address, for a project that cannot receive ETH.
    function withdraw(address payable to) external onlyProject nonReentrant {
        uint256 owed = owedToProject;
        if (owed == 0) revert NothingOwed();
        if (to == address(0)) revert ZeroAddress();
        owedToProject = 0;
        (bool ok,) = to.call{value: owed}("");
        if (!ok) revert TransferFailed();
    }

    /// @notice Pass on a token other than wrapped ETH. Budgets are in ETH, so these go to the project.
    function rescueToken(IERC20 token) external onlyProject notWeth(address(token)) {
        token.safeTransfer(project, token.balanceOf(address(this)));
    }

    /// @notice Pass on an NFT that was sent here by mistake.
    function rescueNft(IERC721 nft, uint256 tokenId) external onlyProject notWeth(address(nft)) {
        nft.transferFrom(address(this), project, tokenId);
    }

    function _clearNext() private {
        nextPledgeBps = 0;
        nextPledgeAt = 0;
    }
}
