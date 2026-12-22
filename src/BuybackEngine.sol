// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {ITreasury, IVault, ISaleRecorder, IStewards} from "./interfaces/IFloorGuard.sol";

/// @title BuybackEngine
/// @notice The protocol's standing floor bid. For each collection the engine quotes a bid that any holder
///         can sell any token into. The bid climbs until someone sells, then steps down and climbs again,
///         so it finds the price the cheapest seller will take without needing a price oracle. It is
///         never more than the collection's Treasury budget holds. Purchases are paid from that budget
///         and the NFT is locked in the Vault.
///
///         A collection's bid is run by its steward: whoever owns the NFT contract, or an account the
///         protocol owner named for collections without a usable owner. No permission is needed to open
///         one.
///
///         One rule keeps that safe: **the bid never jumps**. Nothing anybody does raises what a seller
///         is paid within a transaction, whether it is the steward changing the terms, the protocol owner
///         doing so, or money arriving. Only time raises it. A bid that opens, reopens or had run out of
///         money starts at `MIN_PRICE`, every other change goes on from the bid as it stood. Up to the
///         base the bid doubles every `DOUBLING_TIME`; from there it climbs slowly. So every price is open
///         to every holder before a higher one is, and nobody can shut the others out, let the price rise
///         and then sell to themselves.
///
///         The same goes the other way: nobody can dip the bid for a moment to refuse a sale they see
///         coming. Terms that would lower it on the spot, or make it drop less after the next sale, start
///         it from `MIN_PRICE` again, exactly like a pause. Whoever turns a seller away gives up the climb.
///
///         The rule needs other sellers. Where one party holds most of a collection, can mint more of it,
///         or can stop other people's transfers through the NFT contract, that party can wait for a high
///         price and take it. Look at a collection's contract, and at its bid, before putting money
///         behind it.
contract BuybackEngine is IStewards, IERC721Receiver, Ownable2Step, ReentrancyGuard {
    struct Bid {
        uint128 basePrice; // one step below the last sale: where the slow climb starts
        uint128 maxPrice; // hard cap on the bid, the steward's guard against overpaying
        uint128 fromPrice; // what the bid paid at `lastReset`; never above the base
        uint40 lastReset;
        uint16 growthBpsPerDay; // climb above the base, as a share of the base
        uint16 stepDownBps; // drop applied to the sale price to get the next base
        bool active;
    }

    uint256 public constant BPS = 10_000;
    /// @notice Below its base the bid doubles in this time. Each doubling is drawn as a straight line, so
    ///         somebody who keeps restarting the climb can bring it down to about four hours, no further.
    uint256 public constant DOUBLING_TIME = 6 hours;
    /// @notice The lowest price the engine pays, the lowest base, and where a new bid starts.
    uint256 public constant MIN_PRICE = 0.0001 ether;
    /// @notice The fastest climb above the base: half the base a day.
    uint256 public constant MAX_GROWTH_BPS_PER_DAY = 5_000;
    /// @notice The largest drop after a sale. More would only strand a collection's own money.
    uint256 public constant MAX_STEP_DOWN_BPS = 5_000;
    /// @notice A sale far below the base lowers the base by three steps, but never by more than half before
    ///         the step itself. So nobody can wipe out a collection's base by giving one token away.
    uint256 public constant MAX_BASE_DROP_BPS = 5_000;
    uint256 private constant OWNER_CALL_GAS = 50_000;

    ITreasury public immutable treasury;
    IVault public immutable vault;
    /// @notice Optional. Buyback fills are floor-type sales.
    ISaleRecorder public saleRecorder;

    mapping(address collection => Bid) public bids;
    /// @notice An account the protocol owner named as steward of a collection, next to the NFT
    ///         contract's own owner. For contracts that have no owner, or one that cannot make calls.
    mapping(address collection => address) public appointedSteward;
    /// @notice Paused through `pauseBid`. Only the protocol owner can let such a bid run again.
    mapping(address collection => bool) public onHold;
    /// @notice May lower a collection's prices or pause its bid, never raise anything. Meant for a fast key
    ///         that can react to a falling market while the owner sits behind a timelock.
    address public guardian;

    event BidConfigured(
        address indexed collection,
        uint256 basePrice,
        uint256 maxPrice,
        uint256 growthBpsPerDay,
        uint256 stepDownBps,
        bool active
    );
    event Buyback(
        address indexed collection,
        uint256 indexed tokenId,
        address indexed seller,
        uint256 price,
        uint256 vaultId
    );
    event SaleRecorderSet(address saleRecorder);
    event CurveRestarted(address indexed collection);
    event GuardianSet(address guardian);
    event BidLowered(address indexed collection, uint256 basePrice, uint256 maxPrice);
    event BidPaused(address indexed collection);
    event StewardAppointed(address indexed collection, address steward);

    error InactiveCollection();
    error InvalidConfig();
    error NotAContract();
    error BidBelowMinimum(uint256 bid, uint256 minPrice);
    error NothingToBid();
    error NotTreasury();
    error NotGuardian();
    error NotSteward();
    error MinPriceRequired();
    error OnHold();

    modifier onlySteward(address collection) {
        if (msg.sender != owner() && !isSteward(collection, msg.sender)) revert NotSteward();
        _;
    }

    /// @dev For bids that exist: a collection that never opened one has nothing to lower or to pause.
    modifier onlyGuardian(address collection) {
        if (msg.sender != guardian && msg.sender != owner()) revert NotGuardian();
        if (bids[collection].maxPrice == 0) revert InactiveCollection();
        _;
    }

    constructor(address owner_, ITreasury treasury_, IVault vault_) Ownable(owner_) {
        treasury = treasury_;
        vault = vault_;
    }

    /// @notice The price the engine pays right now for any token of `collection`: the climb, limited by
    ///         the steward's cap and by what the collection's budget holds.
    function currentBid(address collection) public view returns (uint256) {
        Bid memory bid = bids[collection];
        if (!bid.active) return 0;
        uint256 price = _climb(bid);
        uint256 budget = treasury.budgetOf(collection);
        return price < budget ? price : budget;
    }

    /// @notice Where the climb stands, whatever the budget holds.
    function curvePrice(address collection) external view returns (uint256) {
        return _climb(bids[collection]);
    }

    /// @notice Whether a sale into the bid would go through right now.
    function isFillable(address collection) external view returns (bool) {
        return currentBid(collection) >= MIN_PRICE;
    }

    /// @notice Sell `tokenId` to the protocol at the current bid. The caller must own the token and have
    ///         approved this contract.
    /// @param minPrice Reverts if the bid is lower.
    function sell(address collection, uint256 tokenId, uint256 minPrice)
        external
        nonReentrant
        returns (uint256 vaultId)
    {
        return _sell(collection, tokenId, msg.sender, msg.sender, minPrice);
    }

    /// @notice Sell by sending the token here: `safeTransferFrom(you, engine, tokenId, data)`, where
    ///         `data` is the lowest price you accept, ABI-encoded as one uint256. One transaction, no
    ///         approval. Many collections that enforce royalties let owners move their own tokens but
    ///         stop contracts from pulling them; for those this is the only way to sell.
    /// @dev The caller is the collection. A contract that lies about having received a token can only
    ///      reach a bid opened for that same contract, and that bid's own budget. A safe transfer without
    ///      a price reverts, and so does minting straight to this contract. A plain `transferFrom` never
    ///      reaches this function: a token sent that way is neither sold nor returned.
    function onERC721Received(address, address from, uint256 tokenId, bytes calldata data)
        external
        nonReentrant
        returns (bytes4)
    {
        if (data.length != 32 || from == address(0)) revert MinPriceRequired();
        _sell(msg.sender, tokenId, address(this), from, abi.decode(data, (uint256)));
        return IERC721Receiver.onERC721Received.selector;
    }

    function _sell(address collection, uint256 tokenId, address holder, address seller, uint256 minPrice)
        private
        returns (uint256 vaultId)
    {
        Bid storage bid = bids[collection];
        if (!bid.active) revert InactiveCollection();
        uint256 price = currentBid(collection);
        if (price < MIN_PRICE) revert NothingToBid();
        if (price < minPrice) revert BidBelowMinimum(price, minPrice);

        // The next round starts one step below this sale. A sale on the way up to the base, or limited by
        // a thin budget, may be far below that base: it pulls the base down by three steps at most, so the
        // base follows a falling market without one cheap sale collapsing it. The bid itself always goes
        // on from this sale.
        uint256 drop = Math.min(3 * uint256(bid.stepDownBps), MAX_BASE_DROP_BPS);
        uint256 anchor = uint256(bid.basePrice) * (BPS - drop) / BPS;
        if (price > anchor) anchor = price;
        bid.basePrice = _atLeastMin(anchor * (BPS - bid.stepDownBps) / BPS);
        bid.fromPrice = _atLeastMin(price * (BPS - bid.stepDownBps) / BPS);
        bid.lastReset = uint40(block.timestamp);

        IERC721(collection).transferFrom(holder, address(vault), tokenId);
        vaultId = vault.registerDeposit(collection, tokenId, price);
        treasury.spend(collection, price, payable(seller));

        if (address(saleRecorder) != address(0)) {
            // price reporting is best effort and must never block a buyback
            try saleRecorder.recordSale(collection, price) {} catch {}
        }
        emit Buyback(collection, tokenId, seller, price, vaultId);
    }

    /// @notice Called by the Treasury whenever a collection's budget grows. If the budget did not cover the
    ///         climb until now, the budget was the bid, and the climb goes on from there. So money arriving
    ///         does not raise the bid, whoever sends it and however much it is: a seller has to wait, in
    ///         public, like every other seller.
    function onBudgetIncrease(address collection, uint256 budgetBefore) external {
        if (msg.sender != address(treasury)) revert NotTreasury();
        Bid storage bid = bids[collection];
        if (!bid.active || budgetBefore >= _climb(bid)) return;
        if (budgetBefore > bid.basePrice) bid.basePrice = uint128(budgetBefore);
        bid.fromPrice = _atLeastMin(budgetBefore);
        bid.lastReset = uint40(block.timestamp);
        emit CurveRestarted(collection);
    }

    /// @notice Open a collection's bid, or change it. For the collection's steward and the protocol owner.
    ///         A new bid opens at `MIN_PRICE` and doubles every `DOUBLING_TIME` until it reaches
    ///         `basePrice` or someone sells: 1 ETH takes a little over three days. A higher base is reached
    ///         the same way, from the standing bid. The bid starts from `MIN_PRICE` again when it reopens
    ///         after a pause, when the new base is below the standing bid, and when the new step is smaller
    ///         than the old one. To change something else, name a base at or above the standing bid.
    /// @param basePrice Up to here the bid climbs fast. Set it near the floor, or a little below.
    /// @param maxPrice The bid never goes above this.
    /// @param growthBpsPerDay The climb above the base, as a share of the base.
    /// @param stepDownBps The drop after each sale.
    function configureBid(
        address collection,
        uint128 basePrice,
        uint128 maxPrice,
        uint16 growthBpsPerDay,
        uint16 stepDownBps,
        bool active
    ) external onlySteward(collection) {
        if (
            basePrice < MIN_PRICE || basePrice > maxPrice || stepDownBps > MAX_STEP_DOWN_BPS
                || growthBpsPerDay > MAX_GROWTH_BPS_PER_DAY
        ) revert InvalidConfig();
        if (active && onHold[collection]) {
            if (msg.sender != owner()) revert OnHold();
            delete onHold[collection];
        }
        Bid storage bid = bids[collection];
        uint256 standing = stepDownBps < bid.stepDownBps ? 0 : currentBid(collection);
        bid.growthBpsPerDay = growthBpsPerDay;
        bid.stepDownBps = stepDownBps;
        _restart(bid, standing, basePrice, maxPrice);
        bid.active = active;
        emit BidConfigured(collection, basePrice, maxPrice, growthBpsPerDay, stepDownBps, active);
    }

    /// @notice Guardian or owner: lower a collection's base and maximum price. Neither ever goes up: of the
    ///         price given and the one that stands, the lower counts, so a sale or a change that comes first
    ///         cannot make this fail.
    function lowerBid(address collection, uint128 basePrice, uint128 maxPrice)
        external
        onlyGuardian(collection)
    {
        if (basePrice < MIN_PRICE || basePrice > maxPrice) revert InvalidConfig();
        Bid storage bid = bids[collection];
        if (basePrice > bid.basePrice) basePrice = bid.basePrice;
        if (maxPrice > bid.maxPrice) maxPrice = bid.maxPrice;
        _restart(bid, currentBid(collection), basePrice, maxPrice);
        emit BidLowered(collection, basePrice, maxPrice);
    }

    /// @notice Guardian or owner: stop a collection's bid. It runs again only when the protocol owner says
    ///         so. There is no price to get wrong here, so nothing that comes first can make this fail.
    function pauseBid(address collection) external onlyGuardian(collection) {
        onHold[collection] = true;
        bids[collection].active = false;
        emit BidPaused(collection);
    }

    /// @dev The climb goes on from what the bid paid until now. If the new base is lower than that, it starts
    ///      from the bottom: a cut that kept the rest of the climb would let a steward turn away every sale
    ///      they see coming, at almost no cost, until the price is high enough to sell to themselves.
    function _restart(Bid storage bid, uint256 standing, uint128 basePrice, uint128 maxPrice) private {
        uint128 from = _atLeastMin(standing);
        bid.basePrice = basePrice;
        bid.maxPrice = maxPrice;
        bid.fromPrice = from > basePrice ? uint128(MIN_PRICE) : from;
        bid.lastReset = uint40(block.timestamp);
    }

    /// @notice Name a steward for a collection whose own contract has no owner that can act. It does not
    ///         take anything from the NFT contract's owner, who stays a steward. Zero removes it.
    function appointSteward(address collection, address steward) external onlyOwner {
        appointedSteward[collection] = steward;
        emit StewardAppointed(collection, steward);
    }

    /// @inheritdoc IStewards
    function isSteward(address collection, address account) public view returns (bool) {
        if (account == address(0)) return false;
        return account == appointedSteward[collection] || account == collectionOwner(collection);
    }

    /// @notice What the NFT contract's own `owner()` returns, or zero if it has none.
    function collectionOwner(address collection) public view returns (address) {
        (bool ok, bytes memory data) =
            collection.staticcall{gas: OWNER_CALL_GAS}(abi.encodeCall(this.owner, ()));
        if (!ok || data.length != 32) return address(0);
        uint256 raw = abi.decode(data, (uint256));
        return raw > type(uint160).max ? address(0) : address(uint160(raw));
    }

    function setGuardian(address guardian_) external onlyOwner {
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    function setSaleRecorder(ISaleRecorder saleRecorder_) external onlyOwner {
        if (address(saleRecorder_) != address(0) && address(saleRecorder_).code.length == 0) {
            revert NotAContract();
        }
        saleRecorder = saleRecorder_;
        emit SaleRecorderSet(address(saleRecorder_));
    }

    /// @dev Two stretches. From `fromPrice` the price doubles every `DOUBLING_TIME` until it meets the
    ///      base. From there it climbs by a fixed share of the base a day, up to the cap. A paused bid does
    ///      not climb.
    function _climb(Bid memory bid) private view returns (uint256 price) {
        if (!bid.active) return bid.fromPrice;
        uint256 elapsed = block.timestamp - bid.lastReset;
        uint256 from = bid.fromPrice;
        uint256 base = bid.basePrice;
        if (from < base) {
            // whole doublings that fit under the base, then what is left of the way
            uint256 doublings = Math.log2(base / from);
            uint256 last = from << doublings;
            uint256 untilBase = doublings * DOUBLING_TIME + Math.ceilDiv((base - last) * DOUBLING_TIME, last);
            if (elapsed < untilBase) {
                price = from << (elapsed / DOUBLING_TIME);
                return price + price * (elapsed % DOUBLING_TIME) / DOUBLING_TIME;
            }
            elapsed -= untilBase;
        }
        price = base + base * bid.growthBpsPerDay * elapsed / (BPS * 1 days);
        if (price > bid.maxPrice) price = bid.maxPrice;
    }

    function _atLeastMin(uint256 price) private pure returns (uint128) {
        return uint128(price < MIN_PRICE ? MIN_PRICE : price);
    }
}
