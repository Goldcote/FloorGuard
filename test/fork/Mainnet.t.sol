// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {Treasury} from "../../src/Treasury.sol";
import {BuybackEngine} from "../../src/BuybackEngine.sol";
import {Vault} from "../../src/Vault.sol";
import {FloorPledge} from "../../src/FloorPledge.sol";
import {FloorPledgeFactory} from "../../src/FloorPledgeFactory.sol";
import {FloorSweeper, IFlashLender} from "../../src/periphery/FloorSweeper.sol";
import {SalesFloorOracle} from "../../src/oracles/SalesFloorOracle.sol";
import {ChainlinkVRFRandomness, IVRFCoordinatorV2Plus} from "../../src/randomness/ChainlinkVRFRandomness.sol";
import {IWETH, IRandomnessConsumer} from "../../src/interfaces/IFloorGuard.sol";
import {WETH9Code} from "../mocks/WETH9Code.sol";

/// @dev The parts of Seaport 1.6 the tests use.
interface ISeaport {
    struct OfferItem {
        uint8 itemType;
        address token;
        uint256 identifierOrCriteria;
        uint256 startAmount;
        uint256 endAmount;
    }

    struct ConsiderationItem {
        uint8 itemType;
        address token;
        uint256 identifierOrCriteria;
        uint256 startAmount;
        uint256 endAmount;
        address payable recipient;
    }

    struct OrderParameters {
        address offerer;
        address zone;
        OfferItem[] offer;
        ConsiderationItem[] consideration;
        uint8 orderType;
        uint256 startTime;
        uint256 endTime;
        bytes32 zoneHash;
        uint256 salt;
        bytes32 conduitKey;
        uint256 totalOriginalConsiderationItems;
    }

    struct Order {
        OrderParameters parameters;
        bytes signature;
    }

    struct AdvancedOrder {
        OrderParameters parameters;
        uint120 numerator;
        uint120 denominator;
        bytes signature;
        bytes extraData;
    }

    struct CriteriaResolver {
        uint256 orderIndex;
        uint8 side;
        uint256 index;
        uint256 identifier;
        bytes32[] criteriaProof;
    }

    function validate(Order[] calldata orders) external returns (bool);
    function fulfillAdvancedOrder(
        AdvancedOrder calldata order,
        CriteriaResolver[] calldata resolvers,
        bytes32 fulfillerConduitKey,
        address recipient
    ) external payable returns (bool);
}

interface IBlurPool {
    function deposit() external payable;
    function balanceOf(address account) external view returns (uint256);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @dev The transfer rulebook most royalty-enforcing collections use (Limit Break's validator).
interface ITransferValidator {
    function getCollectionSecurityPolicy(address collection)
        external
        view
        returns (
            uint8 ruleset,
            uint48 listId,
            address custom,
            uint8 options,
            uint16 rulesetOptions,
            uint16 tokenType
        );
    function createListCopy(string calldata name, uint48 sourceListId) external returns (uint48 id);
    function applyListToCollection(address collection, uint48 id) external;
    function addAccountsToList(uint48 id, uint8 listType, address[] calldata accounts) external;
}

/// @dev The subscription side of Chainlink's VRF v2.5 coordinator.
interface ISubscriptions {
    error InvalidConsumer(uint256 subId, address consumer);

    function createSubscription() external returns (uint256 subId);
    function addConsumer(uint256 subId, address consumer) external;
    function fundSubscriptionWithNative(uint256 subId) external payable;
    function pendingRequestExists(uint256 subId) external view returns (bool);
}

/// @notice FloorGuard against the real contracts on a copy of Ethereum mainnet: Seaport 1.6 (OpenSea),
///         WETH, Morpho Blue, Chainlink VRF, and real collections with their real transfer rules. Skipped
///         unless an endpoint is given:
///
///             MAINNET_RPC_URL=<url> forge test --match-path test/fork/Mainnet.t.sol -vv
///
///         With MAINNET_FORK_BLOCK=<number> as well, the copy is of that block instead of the newest: the same
///         result every time, and Forge keeps what it downloads. Free endpoints refuse the six tests at
///         once ("over rate limit"); add --threads 1 and run it again until they are all in the cache.
contract MainnetForkTest is Test {
    ISeaport internal constant SEAPORT = ISeaport(0x0000000000000068F116a894984e2DB1123eB395);
    address internal constant CONDUIT = 0x1E0049783F008A0085193E00003D00cd54003c71;
    bytes32 internal constant CONDUIT_KEY =
        0x0000007b02230091a7ed01230072f7006a004d60a8d4e71d599b8104250f0000;
    address payable internal constant OPENSEA_FEE = payable(0x0000a26b00c1F0DF003000390027140000fAa719);
    IWETH internal constant WETH = IWETH(0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2);
    IFlashLender internal constant MORPHO = IFlashLender(0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb);
    ITransferValidator internal constant VALIDATOR =
        ITransferValidator(0x721C008fdff27BF06E7E123956E2Fe03B63342e3);
    address internal constant VRF_COORDINATOR = 0xD7f86b4b8Cae7D942340FF628F82735b7a20893a;
    bytes32 internal constant VRF_200_GWEI =
        0x8077df514608a09f83e4e8d300645594e5d7234665448ba83f51a50f842bd3d9;

    address internal constant MILADY = 0x5Af0D9827E0c53E4799BB226655A1de152A425a5;
    address internal constant GOOD_VIBES_CLUB = 0xB8Ea78fcaCEf50d41375E44E6814ebbA36Bb33c4; // enforces royalties

    address internal gov = makeAddr("gov");
    Treasury internal treasury;
    Vault internal vault;
    BuybackEngine internal engine;
    FloorPledgeFactory internal factory;
    FloorSweeper internal sweeper;

    function setUp() public {
        string memory url = vm.envOr("MAINNET_RPC_URL", string(""));
        if (bytes(url).length == 0) {
            vm.skip(true);
            return;
        }
        uint256 atBlock = vm.envOr("MAINNET_FORK_BLOCK", uint256(0));
        if (atBlock == 0) vm.createSelectFork(url);
        else vm.createSelectFork(url, atBlock);
        vm.startPrank(gov);
        treasury = new Treasury(gov);
        SalesFloorOracle oracle = new SalesFloorOracle(gov);
        vault = new Vault(gov, treasury, oracle);
        engine = new BuybackEngine(gov, treasury, vault);
        treasury.setSpender(address(engine));
        vault.setEngine(address(engine));
        engine.setSaleRecorder(oracle);
        oracle.setReporter(address(engine), true);
        vm.stopPrank();
        factory = new FloorPledgeFactory(treasury, WETH);
        sweeper = new FloorSweeper(address(engine), WETH, MORPHO);
        vm.deal(address(sweeper), 0); // someone once sent a wei to this address on the real chain
        vm.deal(address(this), 1_000 ether);
    }

    /// The whole loop, on OpenSea's own contract. A holder lists at 0.9 ETH with the creator's 5% going to
    /// the project's pledge address. Someone with no money at all buys it with a flash loan, sells it
    /// into the bid and keeps the difference. The royalty lands in the pledge and becomes the next bid.
    function test_openSeaListingIsSweptWithoutCapital_andItsRoyaltyRefillsTheFloor() public {
        address steward = _steward(MILADY);
        _openBid(MILADY, 1 ether);
        vm.prank(steward);
        FloorPledge pledge = factory.create(MILADY, 10_000, 0);

        (address holder, uint256 tokenId) = _walletHolder(MILADY, 1);
        uint256 holderBefore = holder.balance;
        ISeaport.OrderParameters memory listing =
            _list(MILADY, tokenId, holder, 0.9 ether, payable(address(pledge)));

        address nobody = makeAddr("nobody");
        vm.prank(nobody);
        uint256 profit = sweeper.sweep(
            FloorSweeper.Purchase({
                collection: MILADY,
                tokenId: tokenId,
                market: address(SEAPORT),
                cost: 0.9 ether,
                data: abi.encodeCall(
                    ISeaport.fulfillAdvancedOrder,
                    (
                        ISeaport.AdvancedOrder(listing, 1, 1, "", ""),
                        new ISeaport.CriteriaResolver[](0),
                        bytes32(0),
                        address(sweeper)
                    )
                )
            }),
            0.05 ether
        );

        assertEq(IERC721(MILADY).ownerOf(tokenId), address(vault), "the NFT is off the market");
        assertEq(profit, 0.1 ether);
        assertEq(nobody.balance, 0.1 ether, "earned without any capital");
        assertEq(holder.balance - holderBefore, 0.846 ether, "the holder got the listed price less fees");
        assertEq(address(pledge).balance, 0.045 ether, "OpenSea's contract paid the pledge");
        assertEq(treasury.budgetOf(MILADY), 0);
        pledge.flush();
        assertEq(treasury.budgetOf(MILADY), 0.045 ether, "and the royalty is floor budget again");
        assertEq(address(sweeper).balance, 0);
        assertEq(WETH.balanceOf(address(sweeper)), 0);
    }

    /// An accepted offer pays the creator in WETH; the pledge turns it into budget too.
    function test_royaltyPaidInRealWeth() public {
        assertEq(address(WETH).codehash, keccak256(WETH9Code.CODE)); // what the other tests run against
        vm.prank(_steward(MILADY));
        FloorPledge pledge = factory.create(MILADY, 5_000, 0);
        WETH.deposit{value: 1 ether}();
        (bool ok,) =
            address(WETH).call(abi.encodeWithSignature("transfer(address,uint256)", address(pledge), 1 ether));
        assertTrue(ok);
        pledge.flush();
        assertEq(treasury.budgetOf(MILADY), 0.5 ether);
    }

    /// Blur's exchange pays royalties on accepted bids inside Blur's own pool, which only the holder can take
    /// ETH out of, and which has no `transfer`. For Milady that was 0.09 ETH in one transaction of June 2024.
    function test_royaltyPaidInsideBlursPool() public {
        IBlurPool pool = IBlurPool(0x0000000000A39bb272e79075ade125fd351887Ac);
        address exchange = 0xb2ecfE4E4D61f8790bbb9DE2D1259B9e2410CEA5;
        address project = _steward(MILADY);
        vm.prank(project);
        FloorPledge pledge = factory.create(MILADY, 10_000, 0);
        address bidder = makeAddr("bidder");
        vm.deal(bidder, 1 ether);
        vm.prank(bidder);
        pool.deposit{value: 1 ether}();
        vm.prank(exchange);
        pool.transferFrom(bidder, address(pledge), 1 ether);

        pledge.flush();
        assertEq(treasury.budgetOf(MILADY), 0); // it is not here yet
        pledge.unwrap(IWETH(address(pool)));
        pledge.flush();
        assertEq(pool.balanceOf(address(pledge)), 0);
        assertEq(treasury.budgetOf(MILADY), 1 ether);
    }

    /// A collection that enforces royalties stops the engine from pulling a token, so `sell` cannot
    /// work there. Sending the token works, with nothing to set up.
    function test_royaltyEnforcingCollection_sellsBySending() public {
        address c = GOOD_VIBES_CLUB;
        _openBid(c, 0.1 ether);
        (address holder, uint256 tokenId) = _walletHolder(c, 1);

        vm.startPrank(holder);
        IERC721(c).approve(address(engine), tokenId);
        vm.expectRevert();
        engine.sell(c, tokenId, 0);

        uint256 before = holder.balance;
        IERC721(c).safeTransferFrom(holder, address(engine), tokenId, abi.encode(uint256(0.1 ether)));
        vm.stopPrank();
        assertEq(holder.balance - before, 0.1 ether);
        assertEq(IERC721(c).ownerOf(tokenId), address(vault));
        _auctionTo(1, makeAddr("buyer"), c, tokenId);
    }

    /// The strictest collections also stop our contracts from sending on what they own. Their own
    /// allow-list fixes it: the project copies its list, applies the copy and adds two addresses.
    function test_strictCollection_worksOnceTheProjectAllowsUs() public {
        address c = 0x307AF7d28AfEE82092aA95D35644898311CA5360; // Chimpers
        address steward = _steward(c);
        _openBid(c, 0.1 ether);
        (address holder, uint256 tokenId) = _walletHolder(c, 1);

        vm.prank(holder);
        vm.expectRevert();
        IERC721(c).safeTransferFrom(holder, address(engine), tokenId, abi.encode(uint256(0)));

        (, uint48 listId,,,,) = VALIDATOR.getCollectionSecurityPolicy(c);
        address[] memory ours = new address[](2);
        ours[0] = address(engine);
        ours[1] = address(vault);
        vm.startPrank(steward);
        uint48 own = VALIDATOR.createListCopy("FloorGuard", listId);
        VALIDATOR.addAccountsToList(own, 1, ours);
        VALIDATOR.applyListToCollection(c, own);
        vm.stopPrank();

        vm.prank(holder);
        IERC721(c).safeTransferFrom(holder, address(engine), tokenId, abi.encode(uint256(0)));
        assertEq(IERC721(c).ownerOf(tokenId), address(vault));
        _auctionTo(1, makeAddr("buyer"), c, tokenId);
    }

    /// The vault's daily draw asks Chainlink's own coordinator, paid in ETH. Its answer is stood in for: only
    /// their oracles can make one.
    function test_theDailyDrawIsAcceptedByChainlink() public {
        ISubscriptions subscriptions = ISubscriptions(VRF_COORDINATOR);
        uint256 id = subscriptions.createSubscription();
        subscriptions.fundSubscriptionWithNative{value: 1 ether}(id);
        ChainlinkVRFRandomness adapter = new ChainlinkVRFRandomness(
            gov, IVRFCoordinatorV2Plus(VRF_COORDINATOR), IRandomnessConsumer(address(vault)), VRF_200_GWEI, id
        );
        vm.prank(gov);
        vault.setRandomness(adapter);
        // the step a deployer forgets: every adapter must be added to the subscription
        vm.expectRevert(abi.encodeWithSelector(ISubscriptions.InvalidConsumer.selector, id, address(adapter)));
        vault.requestUnlockRound();
        subscriptions.addConsumer(id, address(adapter));

        vault.requestUnlockRound();
        assertTrue(subscriptions.pendingRequestExists(id));
        uint256[] memory words = new uint256[](1);
        words[0] = 42;
        uint256 requestId = vault.roundRequestId();
        uint256 callbackGas = adapter.callbackGasLimit();
        vm.prank(VRF_COORDINATOR);
        adapter.rawFulfillRandomWords{gas: callbackGas}(requestId, words);
        assertEq(vault.roundSeed(), 42);
    }

    // ---------------------------------------------------------------- helpers

    /// The collection's owner opens a bid with 1 ETH behind it, and four days later it stands at its base.
    function _openBid(address c, uint128 base) internal {
        vm.prank(_steward(c));
        engine.configureBid(c, base, 2 ether, 0, 1_500, true);
        treasury.deposit{value: 1 ether}(c);
        assertEq(engine.currentBid(c), 0.0001 ether);
        skip(4 days);
        assertEq(engine.currentBid(c), base);
    }

    function _steward(address collection) internal view returns (address steward) {
        steward = engine.collectionOwner(collection);
        assertTrue(steward != address(0), "the collection has an owner");
    }

    /// A token held by an ordinary wallet, whoever that is today.
    function _walletHolder(address collection, uint256 from) internal view returns (address, uint256) {
        for (uint256 id = from; id < from + 200; ++id) {
            try IERC721(collection).ownerOf(id) returns (address o) {
                if (o.code.length == 0 && o != address(0) && uint160(o) > 0xffff) return (o, id);
            } catch {}
        }
        revert("no wallet holder found");
    }

    /// Lists a token on Seaport as OpenSea does: 1% to OpenSea, 5% to the creator, the rest to the holder.
    function _list(address c, uint256 tokenId, address holder, uint256 price, address payable creator)
        internal
        returns (ISeaport.OrderParameters memory p)
    {
        p.offerer = holder;
        p.offer = new ISeaport.OfferItem[](1);
        p.offer[0] = ISeaport.OfferItem(2, c, tokenId, 1, 1);
        p.consideration = new ISeaport.ConsiderationItem[](3);
        uint256 fee = price / 100;
        uint256 royalty = price * 5 / 100;
        uint256 rest = price - fee - royalty;
        p.consideration[0] = ISeaport.ConsiderationItem(0, address(0), 0, rest, rest, payable(holder));
        p.consideration[1] = ISeaport.ConsiderationItem(0, address(0), 0, fee, fee, OPENSEA_FEE);
        p.consideration[2] = ISeaport.ConsiderationItem(0, address(0), 0, royalty, royalty, creator);
        p.startTime = block.timestamp;
        p.endTime = block.timestamp + 1 days;
        p.conduitKey = CONDUIT_KEY;
        p.totalOriginalConsiderationItems = 3;
        ISeaport.Order[] memory orders = new ISeaport.Order[](1);
        orders[0] = ISeaport.Order(p, "");
        vm.startPrank(holder);
        IERC721(c).setApprovalForAll(CONDUIT, true);
        SEAPORT.validate(orders);
        vm.stopPrank();
    }

    /// The other end of a holding's life: a public auction to an ordinary buyer.
    function _auctionTo(uint256 vaultId, address buyer, address c, uint256 tokenId) internal {
        vm.startPrank(gov);
        vault.governanceUnlock(vaultId);
        vault.startAuction(vaultId);
        vm.stopPrank();
        skip(3 days); // it opens a day after it is started
        uint256 price = vault.auctionPrice(vaultId);
        vm.deal(buyer, price);
        vm.prank(buyer);
        vault.buy{value: price}(vaultId);
        assertEq(IERC721(c).ownerOf(tokenId), buyer);
        assertEq(treasury.budgetOf(c), 0.9 ether + price, "the proceeds are budget again");
    }
}
