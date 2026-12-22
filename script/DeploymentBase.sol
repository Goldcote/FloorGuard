// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Treasury} from "../src/Treasury.sol";
import {Marketplace} from "../src/Marketplace.sol";
import {BuybackEngine} from "../src/BuybackEngine.sol";
import {Vault} from "../src/Vault.sol";
import {PredictionMarket} from "../src/PredictionMarket.sol";
import {Points} from "../src/Points.sol";
import {VaultRaffle} from "../src/VaultRaffle.sol";
import {Games} from "../src/Games.sol";
import {TicketRaffle} from "../src/TicketRaffle.sol";
import {Lottery} from "../src/Lottery.sol";
import {IPLicenseManager} from "../src/IPLicenseManager.sol";
import {FloorPledgeFactory} from "../src/FloorPledgeFactory.sol";
import {FloorSweeper, IFlashLender} from "../src/periphery/FloorSweeper.sol";
import {SalesFloorOracle} from "../src/oracles/SalesFloorOracle.sol";
import {PushFloorOracle} from "../src/oracles/PushFloorOracle.sol";
import {ChainlinkVRFRandomness, IVRFCoordinatorV2Plus} from "../src/randomness/ChainlinkVRFRandomness.sol";
import {IRandomnessProvider, IRandomnessConsumer, IWETH} from "../src/interfaces/IFloorGuard.sol";

/// @dev The part of Chainlink's coordinator that tells who pays for the randomness, and what a draw may cost.
interface IVRFSubscriptions {
    function getSubscription(uint256 subId)
        external
        view
        returns (
            uint96 balance,
            uint96 nativeBalance,
            uint64 requests,
            address subOwner,
            address[] memory consumers
        );

    /// @return exists Whether Chainlink serves this key hash
    /// @return maxGas The highest gas price it answers at, in wei
    function s_provingKeys(bytes32 keyHash) external view returns (bool exists, uint64 maxGas);

    function s_config()
        external
        view
        returns (
            uint16 minimumRequestConfirmations,
            uint32 maxGasLimit,
            bool reentrancyLock,
            uint32 stalenessSeconds,
            uint32 gasAfterPaymentCalculation,
            uint32 fulfillmentFlatFeeNative,
            uint32 fulfillmentFlatFeeLinkDiscount,
            uint8 nativePremiumPercentage,
            uint8 linkPremiumPercentage
        );
}

/// @notice What a deployment consists of, how it is written to `deployments/<chainId>.json` and read back,
///         and the checks that every part is what it claims to be and points where it should. Deploy,
///         AcceptOwnership and CheckDeployment all use the same ones.
///
///         The file comes from whoever deployed, so nothing in it is taken on trust: every contract's code is
///         compared with what this repository builds, the timelock's address proves who it was built for, and
///         each contract's first event has to be among those that were read.
abstract contract DeploymentBase is Script {
    using stdJson for string;

    uint256 internal constant POINTS_PER_ETH_OF_FEES = 2_500e18;
    uint256 internal constant MIN_TIMELOCK = 2 days;
    uint256 internal constant LOCAL = 31_337;
    uint256 internal constant ETHEREUM = 1;
    uint256 internal constant SEPOLIA = 11_155_111;
    uint256 internal constant OPTIMISM = 10;
    uint256 internal constant BASE = 8_453;
    uint256 internal constant BASE_SEPOLIA = 84_532;
    /// @dev Morpho Blue has the same address on Ethereum, Base and both test networks.
    address internal constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;

    /// @dev A part that is not deployed is the zero address. A core deployment has everything down to
    ///      `sweeper`; the rest are the optional modules.
    struct Deployment {
        Treasury treasury;
        SalesFloorOracle salesOracle;
        Vault vault;
        BuybackEngine engine;
        address vaultRandomness;
        FloorPledgeFactory pledges;
        FloorSweeper sweeper;
        PushFloorOracle pushOracle;
        Marketplace marketplace;
        PredictionMarket prediction;
        Points points;
        VaultRaffle raffle;
        Games games;
        TicketRaffle ticketRaffle;
        Lottery lottery;
        IPLicenseManager licenses;
        address randomness;
        address gamesRandomness;
        address ticketRaffleRandomness;
        address lotteryRandomness;
        address governor; // who controls the protocol, through the timelock if there is one
        address timelock;
        uint256 timelockDelay; // in seconds, when it was built
        address guardian;
        address weth;
        address lender;
        address vrfCoordinator;
        uint256 deployBlock;
    }

    /// @dev One event of a deployed contract.
    struct Entry {
        address emitter;
        bytes32[] topics;
    }

    // ------------------------------------------------------------------ rules

    /// @notice Everything except local chains and the two test networks named here counts as real.
    function isRealNetwork(uint256 chainId) public pure returns (bool) {
        return chainId != LOCAL && chainId != SEPOLIA && chainId != BASE_SEPOLIA;
    }

    /// @notice Chainlink's VRF v2.5 coordinator, from docs.chain.link/vrf/v2-5/supported-networks, or zero
    ///         for a network this script does not know.
    function officialCoordinator(uint256 chainId) public pure returns (address) {
        if (chainId == ETHEREUM) return 0xD7f86b4b8Cae7D942340FF628F82735b7a20893a;
        if (chainId == BASE) return 0xd5D517aBE5cF79B7e95eC98dB0f0277788aFF634;
        if (chainId == SEPOLIA) return 0x9DdfaCa8183c41ad55329BdeeD9F6A8d53168B1B;
        if (chainId == BASE_SEPOLIA) return 0x5C210eF41CD1a72de73bF76eC39637bB0d3d7BEE;
        return address(0);
    }

    /// @notice Wrapped ETH on the networks this script knows, or zero.
    function officialWeth(uint256 chainId) public pure returns (address) {
        if (chainId == ETHEREUM) return 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
        if (chainId == SEPOLIA) return 0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14;
        if (chainId == OPTIMISM || chainId == BASE || chainId == BASE_SEPOLIA) {
            return 0x4200000000000000000000000000000000000006;
        }
        return address(0);
    }

    /// @notice A plain key can carry code too, a 23-byte pointer (EIP-7702). It is still one key.
    function isPlainKey(address account) public view returns (bool) {
        bytes memory code = account.code;
        return code.length == 0 || (code.length == 23 && bytes3(code) == 0xef0100);
    }

    // ------------------------------------------------------------------ the parts

    /// @notice Every contract that has an owner, with its name. The pledge factory, pledges and the sweeper
    ///         have none. Parts that are not deployed are left out.
    function ownedContracts(Deployment memory d)
        public
        pure
        returns (address[] memory owned, string[] memory names)
    {
        address[18] memory all = [
            address(d.treasury),
            address(d.salesOracle),
            address(d.vault),
            address(d.engine),
            d.vaultRandomness,
            address(d.pushOracle),
            address(d.marketplace),
            address(d.prediction),
            address(d.points),
            address(d.raffle),
            address(d.games),
            address(d.ticketRaffle),
            address(d.lottery),
            address(d.licenses),
            d.randomness,
            d.gamesRandomness,
            d.ticketRaffleRandomness,
            d.lotteryRandomness
        ];
        string[18] memory called = [
            "treasury",
            "sales oracle",
            "vault",
            "engine",
            "vault randomness",
            "push oracle",
            "marketplace",
            "prediction market",
            "points",
            "vault raffle",
            "games",
            "ticket raffle",
            "lottery",
            "licences",
            "raffle randomness",
            "games randomness",
            "ticket raffle randomness",
            "lottery randomness"
        ];
        uint256 n;
        for (uint256 i; i < all.length; ++i) {
            if (all[i] != address(0)) ++n;
        }
        owned = new address[](n);
        names = new string[](n);
        n = 0;
        for (uint256 i; i < all.length; ++i) {
            if (all[i] == address(0)) continue;
            owned[n] = all[i];
            names[n++] = called[i];
        }
    }

    function isFull(Deployment memory d) public pure returns (bool) {
        return address(d.marketplace) != address(0);
    }

    // ------------------------------------------------------------------ checks

    /// @notice Reverts, naming the part, unless everything points where it should and belongs to `owner` or
    ///         is waiting for `owner` to accept it.
    function check(Deployment memory d, address owner) public view {
        require(!isFull(d) || !isRealNetwork(block.chainid), "real network: core only");
        require(isFull(d) || address(d.raffle) == address(0), "core: the vault has a raffle");
        address known = officialWeth(block.chainid);
        require(known == address(0) || d.weth == known, "not the known wrapped ETH");
        _checkFloor(d);
        if (isFull(d)) _checkModules(d);
        _checkRandomness(d);
        _checkControl(d, owner);
    }

    function _checkFloor(Deployment memory d) private view {
        require(address(d.engine.treasury()) == address(d.treasury), "engine: treasury");
        require(address(d.engine.vault()) == address(d.vault), "engine: vault");
        require(address(d.engine.saleRecorder()) == address(d.salesOracle), "engine: sale recorder");
        require(d.engine.guardian() == d.guardian, "engine: guardian");
        require(d.treasury.spender() == address(d.engine), "treasury: spender");
        require(address(d.vault.treasury()) == address(d.treasury), "vault: treasury");
        require(d.vault.engine() == address(d.engine), "vault: engine");
        require(address(d.vault.oracle()) == address(d.salesOracle), "vault: oracle");
        require(address(d.vault.raffle()) == address(d.raffle), "vault: raffle");
        require(address(d.vault.randomness()) == d.vaultRandomness, "vault: randomness");
        require(d.salesOracle.isReporter(address(d.engine)), "sales oracle: engine does not report");
        require(d.weth.code.length != 0, "weth");
        require(address(d.pledges.treasury()) == address(d.treasury), "pledges: treasury");
        require(address(d.pledges.weth()) == d.weth, "pledges: weth");
        require(d.sweeper.engine() == address(d.engine), "sweeper: engine");
        require(address(d.sweeper.weth()) == d.weth, "sweeper: weth");
        require(address(d.sweeper.lender()) == d.lender, "sweeper: lender");
        require(
            d.lender == address(0) || d.lender == MORPHO || officialCoordinator(block.chainid) == address(0),
            "sweeper: not the known lender"
        );
    }

    function _checkModules(Deployment memory d) private view {
        require(address(d.marketplace.treasury()) == address(d.treasury), "marketplace: treasury");
        require(address(d.prediction.treasury()) == address(d.treasury), "prediction market: treasury");
        require(address(d.games.treasury()) == address(d.treasury), "games: treasury");
        require(address(d.ticketRaffle.treasury()) == address(d.treasury), "ticket raffle: treasury");
        require(address(d.lottery.treasury()) == address(d.treasury), "lottery: treasury");
        require(address(d.licenses.treasury()) == address(d.treasury), "licences: treasury");
        require(address(d.licenses.vault()) == address(d.vault), "licences: vault");
        require(address(d.prediction.oracle()) == address(d.pushOracle), "prediction market: oracle");
        require(address(d.marketplace.saleRecorder()) == address(d.salesOracle), "marketplace: sale recorder");
        require(d.salesOracle.isReporter(address(d.marketplace)), "sales oracle: marketplace does not report");

        require(address(d.raffle.points()) == address(d.points), "vault raffle: points");
        require(d.raffle.vault() == address(d.vault), "vault raffle: vault");
        require(d.points.raffle() == address(d.raffle), "points: raffle");
        address[3] memory sources = [address(d.marketplace), address(d.prediction), address(d.games)];
        for (uint256 i; i < sources.length; ++i) {
            require(d.points.rateOf(sources[i]) == POINTS_PER_ETH_OF_FEES, "points: rate");
            require(address(Marketplace(sources[i]).points()) == address(d.points), "module: points");
        }

        require(address(d.raffle.randomness()) == d.randomness, "vault raffle: randomness");
        require(address(d.games.randomness()) == d.gamesRandomness, "games: randomness");
        require(address(d.ticketRaffle.randomness()) == d.ticketRaffleRandomness, "ticket raffle: randomness");
        require(address(d.lottery.randomness()) == d.lotteryRandomness, "lottery: randomness");
    }

    function _checkRandomness(Deployment memory d) private view {
        if (block.chainid == LOCAL) return; // a mock that anyone can answer
        address official = officialCoordinator(block.chainid);
        require(official == address(0) || d.vrfCoordinator == official, "not Chainlink's coordinator");
        _checkAdapter(d, d.vaultRandomness, address(d.vault), "vault randomness");
        if (!isFull(d)) return;
        _checkAdapter(d, d.randomness, address(d.raffle), "raffle randomness");
        _checkAdapter(d, d.gamesRandomness, address(d.games), "games randomness");
        _checkAdapter(d, d.ticketRaffleRandomness, address(d.ticketRaffle), "ticket raffle randomness");
        _checkAdapter(d, d.lotteryRandomness, address(d.lottery), "lottery randomness");
    }

    function _checkAdapter(Deployment memory d, address adapter, address consumer, string memory name)
        private
        view
    {
        ChainlinkVRFRandomness a = ChainlinkVRFRandomness(adapter);
        require(address(a.consumer()) == consumer, string.concat(name, ": consumer"));
        require(address(a.coordinator()) == d.vrfCoordinator, string.concat(name, ": coordinator"));
        require(a.keyHash() != 0 && a.subscriptionId() != 0, string.concat(name, ": subscription"));
        require(a.callbackGasLimit() >= a.MIN_CALLBACK_GAS(), string.concat(name, ": callback gas"));
        // Chainlink takes a request with a mistyped key hash like any other, and then never answers it
        try IVRFSubscriptions(d.vrfCoordinator).s_provingKeys(a.keyHash()) returns (bool exists, uint64) {
            require(exists, string.concat(name, ": Chainlink does not know this key hash"));
        } catch {} // a coordinator that does not say
    }

    /// @notice What a subscription has to hold before Chainlink answers a draw: what the draw could cost at the
    ///         highest gas price of its lane. Below that a request waits, and is dropped after a day. Only what
    ///         the draw did cost is then taken from it, which is far less. The 200,000 are the gas Chainlink
    ///         counts for checking the proof (docs.chain.link/vrf/v2-5/overview/subscription).
    function heldForADraw(address coordinator, ChainlinkVRFRandomness a) public view returns (uint256) {
        (, uint64 maxGas) = IVRFSubscriptions(coordinator).s_provingKeys(a.keyHash());
        (,,,,,,, uint8 premium,) = IVRFSubscriptions(coordinator).s_config();
        return uint256(maxGas) * (200_000 + a.callbackGasLimit()) * (100 + uint256(premium)) / 100;
    }

    function _checkControl(Deployment memory d, address owner) private view {
        bool real = isRealNetwork(block.chainid);
        require(!real || !isPlainKey(d.governor), "real network: OWNER must be a multisig");
        if (d.timelock == address(0)) {
            require(!real, "real network: no timelock");
            require(owner == d.governor, "owner");
        } else {
            require(owner == d.timelock, "the timelock is not the owner");
            require(
                d.timelock == timelockAddress(d.governor, d.timelockDelay, d.deployBlock),
                "timelock: not built for this owner alone"
            );
            TimelockController t = TimelockController(payable(d.timelock));
            require(!real || t.getMinDelay() >= MIN_TIMELOCK, "timelock: delay");
            require(
                t.hasRole(t.PROPOSER_ROLE(), d.governor) && t.hasRole(t.EXECUTOR_ROLE(), d.governor)
                    && t.hasRole(t.CANCELLER_ROLE(), d.governor),
                "timelock: roles"
            );
            require(!t.hasRole(t.DEFAULT_ADMIN_ROLE(), d.governor), "timelock: roles");
        }
        (address[] memory owned, string[] memory names) = ownedContracts(d);
        for (uint256 i; i < owned.length; ++i) {
            if (block.chainid == LOCAL && _isMock(d, owned[i])) continue;
            require(
                Ownable(owned[i]).owner() == owner || Ownable2Step(owned[i]).pendingOwner() == owner,
                string.concat(names[i], ": not the owner's")
            );
        }
    }

    /// @notice Where Deploy puts a timelock with `governor` as its only proposer and executor and without an
    ///         administrator. The address follows from the code, those arguments and the block, so a timelock
    ///         that somebody else can use too, or a later block than the real one, gives another address.
    function timelockAddress(address governor, uint256 delay, uint256 deployBlock)
        public
        pure
        returns (address)
    {
        address[] memory who = new address[](1);
        who[0] = governor;
        bytes memory code =
            abi.encodePacked(type(TimelockController).creationCode, abi.encode(delay, who, who, address(0)));
        return vm.computeCreate2Address(bytes32(deployBlock), keccak256(code));
    }

    /// @notice Reverts, naming the part, unless every contract has exactly the code that this repository
    ///         builds. The same constructor arguments give the same code, fixed addresses included, so a copy
    ///         of each is made here and compared. It has to run at the commit the deployment was made from.
    function checkCode(Deployment memory d, address owner) public {
        _same(d.treasury, new Treasury(owner), "treasury");
        _same(d.salesOracle, new SalesFloorOracle(owner), "sales oracle");
        _same(d.vault, new Vault(owner, d.treasury, d.salesOracle), "vault");
        _same(d.engine, new BuybackEngine(owner, d.treasury, d.vault), "engine");
        require(
            address(d.pledges).codehash
                == address(new FloorPledgeFactory(d.treasury, IWETH(d.weth))).codehash,
            "pledges: not this repository's code"
        );
        require(
            address(d.sweeper).codehash
                == address(new FloorSweeper(address(d.engine), IWETH(d.weth), IFlashLender(d.lender)))
                .codehash,
            "sweeper: not this repository's code"
        );
        _sameAdapter(d, owner, d.vaultRandomness, address(d.vault), "vault randomness");
        if (isFull(d)) _checkCodeOfModules(d, owner);
    }

    function _checkCodeOfModules(Deployment memory d, address owner) private {
        IRandomnessProvider none = IRandomnessProvider(address(0));
        _same(d.points, new Points(owner), "points");
        _same(d.raffle, new VaultRaffle(owner, d.points, address(d.vault), none), "vault raffle");
        _same(d.pushOracle, new PushFloorOracle(owner), "push oracle");
        _same(d.marketplace, new Marketplace(owner, d.treasury), "marketplace");
        _same(d.prediction, new PredictionMarket(owner, d.treasury, d.pushOracle), "prediction market");
        _same(d.games, new Games(owner, d.treasury, none), "games");
        _same(d.ticketRaffle, new TicketRaffle(owner, d.treasury, none), "ticket raffle");
        _same(d.lottery, new Lottery(owner, d.treasury, none), "lottery");
        _same(d.licenses, new IPLicenseManager(owner, d.vault, d.treasury), "licences");
        _sameAdapter(d, owner, d.randomness, address(d.raffle), "raffle randomness");
        _sameAdapter(d, owner, d.gamesRandomness, address(d.games), "games randomness");
        _sameAdapter(d, owner, d.ticketRaffleRandomness, address(d.ticketRaffle), "ticket raffle randomness");
        _sameAdapter(d, owner, d.lotteryRandomness, address(d.lottery), "lottery randomness");
    }

    function _same(Ownable part, Ownable copy, string memory name) private view {
        require(
            address(part).codehash == address(copy).codehash,
            string.concat(name, ": not this repository's code")
        );
    }

    function _sameAdapter(
        Deployment memory d,
        address owner,
        address adapter,
        address consumer,
        string memory name
    ) private {
        if (block.chainid == LOCAL) return; // a mock that anyone can answer
        _same(
            Ownable(adapter),
            new ChainlinkVRFRandomness(
                owner, IVRFCoordinatorV2Plus(d.vrfCoordinator), IRandomnessConsumer(consumer), 0, 0
            ),
            name
        );
    }

    /// @dev Whether `owner` still has to accept `part`.
    function _waiting(address part, address owner) internal view returns (bool) {
        return Ownable(part).owner() != owner && Ownable2Step(part).pendingOwner() == owner;
    }

    function _isMock(Deployment memory d, address part) internal pure returns (bool) {
        return part == d.vaultRandomness || part == d.randomness || part == d.gamesRandomness
            || part == d.ticketRaffleRandomness || part == d.lotteryRandomness;
    }

    /// @dev Prints what no check can decide, because only people know what it should be. For whoever is about
    ///      to accept the contracts, or to put money into them.
    function _describe(Deployment memory d) internal view {
        console2.log(
            "  controlled by", d.governor, isPlainKey(d.governor) ? "(a single key)" : "(a contract)"
        );
        if (d.timelock == address(0)) {
            console2.log("  NO DELAY: the owner acts at once");
        } else {
            uint256 delay = TimelockController(payable(d.timelock)).getMinDelay();
            console2.log("  every owner action waits in public for this many hours:", delay / 1 hours);
        }
        console2.log("  guardian, who can lower or pause a bid at once:", d.guardian);
        if (d.vault.raffleRenounced()) {
            console2.log("  NFTs can leave the vault only by public auction, for good");
        } else if (address(d.vault.raffle()) == address(0)) {
            console2.log("  no raffle: the owner can still name one, once, and so decide where prizes go");
        } else {
            console2.log("  raffle, which hands out prizes:", address(d.vault.raffle()));
        }
        if (block.chainid != LOCAL) _describeDraw(d);
    }

    function _describeDraw(Deployment memory d) private view {
        ChainlinkVRFRandomness a = ChainlinkVRFRandomness(d.vaultRandomness);
        console2.log("  the daily draw is paid by Chainlink subscription", a.subscriptionId());
        try IVRFSubscriptions(d.vrfCoordinator).getSubscription(a.subscriptionId()) returns (
            uint96, uint96 nativeBalance, uint64, address subOwner, address[] memory consumers
        ) {
            console2.log("    which belongs to", subOwner);
            if (a.nativePayment()) {
                uint256 needed = heldForADraw(d.vrfCoordinator, a);
                console2.log("    and holds this many thousandths of an ETH:", nativeBalance / 1e15);
                console2.log("    of which it can never spend this many:", Math.ceilDiv(needed, 1e15));
                if (nativeBalance < needed) {
                    console2.log("    NO DRAW YET: Chainlink answers only while it holds that much");
                }
            } else {
                console2.log("    in LINK: its balance is shown at vrf.chain.link");
            }
            address[5] memory adapters = [
                d.vaultRandomness,
                d.randomness,
                d.gamesRandomness,
                d.ticketRaffleRandomness,
                d.lotteryRandomness
            ];
            for (uint256 i; i < adapters.length; ++i) {
                if (adapters[i] == address(0) || _isAmong(consumers, adapters[i])) continue;
                console2.log("    NO DRAW YET: its owner still has to add the consumer", adapters[i]);
            }
        } catch {
            console2.log("    WHICH DOES NOT EXIST: there will be no draws");
        }
    }

    function _isAmong(address[] memory list, address who) private pure returns (bool) {
        for (uint256 i; i < list.length; ++i) {
            if (list[i] == who) return true;
        }
        return false;
    }

    /// @notice Permissions that a look at the contracts' state cannot show, because they can be given to any
    ///         address: found in their events. Empty right after a clean deployment.
    function extras(Deployment memory d, Entry[] memory log) public pure returns (string[] memory found) {
        string[] memory all = new string[](log.length);
        uint256 n;
        for (uint256 i; i < log.length; ++i) {
            string memory what = _extra(d, log[i]);
            if (bytes(what).length != 0) all[n++] = what;
        }
        found = new string[](n);
        for (uint256 i; i < n; ++i) {
            found[i] = all[i];
        }
    }

    function _extra(Deployment memory d, Entry memory e) private pure returns (string memory) {
        bytes32 kind = e.topics.length != 0 ? e.topics[0] : bytes32(0);
        address who = e.topics.length > 1 ? address(uint160(uint256(e.topics[1]))) : address(0);
        if (e.emitter == d.timelock && kind == IAccessControl.RoleGranted.selector) {
            address account = address(uint160(uint256(e.topics[2])));
            bool isAdmin = e.topics[1] == bytes32(0);
            if (isAdmin ? account == d.timelock : account == d.governor) return "";
            return _named("timelock: a role for ", account);
        }
        if (e.emitter == address(d.salesOracle) && kind == SalesFloorOracle.ReporterSet.selector) {
            if (who == address(d.engine) || (isFull(d) && who == address(d.marketplace))) return "";
            return _named("sales oracle: reporter ", who);
        }
        if (e.emitter == address(d.salesOracle) && kind == SalesFloorOracle.ParamsSet.selector) {
            return "sales oracle: parameters changed";
        }
        if (e.emitter == address(d.engine) && kind == BuybackEngine.StewardAppointed.selector) {
            return _named("engine: steward appointed for ", who);
        }
        if (e.emitter == address(d.treasury) && kind == Treasury.ProjectShareSet.selector) {
            return _named("treasury: project share set for ", who);
        }
        if (e.emitter == address(d.vault)) {
            if (kind == Vault.PlayersCollectionSet.selector) {
                return _named("vault: players' share switched for ", who);
            }
            if (kind == Vault.PlayersShareSet.selector) return "vault: players' share changed";
            if (kind == Vault.MaxOracleAgeSet.selector) return "vault: oracle age changed";
        }
        if (isFull(d) && e.emitter == address(d.points) && kind == Points.RateSet.selector) {
            if (who == address(d.marketplace) || who == address(d.prediction) || who == address(d.games)) {
                return "";
            }
            return _named("points: source ", who);
        }
        return "";
    }

    function _named(string memory what, address who) private pure returns (string memory) {
        return string.concat(what, vm.toString(who));
    }

    /// @dev The events of the contracts that hold permissions, since the deployment. Needs an RPC endpoint.
    ///      Many public ones answer for a limited number of blocks at a time: set LOG_RANGE to that number.
    function _events(Deployment memory d) internal view returns (Entry[] memory log) {
        uint256 range = vm.envOr("LOG_RANGE", block.number - d.deployBlock + 1);
        address[6] memory emitters = [
            address(d.treasury),
            address(d.salesOracle),
            address(d.vault),
            address(d.engine),
            address(d.points),
            d.timelock
        ];
        log = new Entry[](0);
        for (uint256 i; i < emitters.length; ++i) {
            if (emitters[i] == address(0)) continue;
            for (uint256 from = d.deployBlock; from <= block.number; from += range) {
                uint256 to = from + range - 1 < block.number ? from + range - 1 : block.number;
                log = _join(log, vm.eth_getLogs(from, to, emitters[i], new bytes32[](0)));
            }
            // the timelock's address answers for its beginning, see `timelockAddress`
            require(
                emitters[i] == d.timelock || _begins(log, emitters[i]),
                "deployBlock is later than the deployment"
            );
        }
    }

    /// @dev An owned contract's first event names its first owner, and none after it can look like that. If it
    ///      is missing, events were left out.
    function _begins(Entry[] memory log, address emitter) internal pure returns (bool) {
        for (uint256 i; i < log.length; ++i) {
            if (
                log[i].emitter == emitter && log[i].topics.length == 3
                    && log[i].topics[0] == Ownable.OwnershipTransferred.selector && log[i].topics[1] == 0
            ) return true;
        }
        return false;
    }

    function _join(Entry[] memory log, VmSafe.EthGetLogs[] memory part)
        private
        pure
        returns (Entry[] memory all)
    {
        all = new Entry[](log.length + part.length);
        for (uint256 j; j < log.length; ++j) {
            all[j] = log[j];
        }
        for (uint256 j; j < part.length; ++j) {
            all[log.length + j] = Entry(part[j].emitter, part[j].topics);
        }
    }

    // ------------------------------------------------------------------ the deployment file

    function deploymentPath() public view returns (string memory) {
        return string.concat("deployments/", vm.toString(block.chainid), ".json");
    }

    function _write(Deployment memory d, address owner) internal {
        string memory key = "deployment";
        vm.serializeAddress(key, "treasury", address(d.treasury));
        vm.serializeAddress(key, "marketplace", address(d.marketplace));
        vm.serializeAddress(key, "buybackEngine", address(d.engine));
        vm.serializeAddress(key, "vault", address(d.vault));
        vm.serializeAddress(key, "predictionMarket", address(d.prediction));
        vm.serializeAddress(key, "points", address(d.points));
        vm.serializeAddress(key, "vaultRaffle", address(d.raffle));
        vm.serializeAddress(key, "games", address(d.games));
        vm.serializeAddress(key, "salesFloorOracle", address(d.salesOracle));
        vm.serializeAddress(key, "pushFloorOracle", address(d.pushOracle));
        vm.serializeAddress(key, "randomness", d.randomness);
        vm.serializeAddress(key, "gamesRandomness", d.gamesRandomness);
        vm.serializeAddress(key, "vaultRandomness", d.vaultRandomness);
        vm.serializeAddress(key, "ticketRaffle", address(d.ticketRaffle));
        vm.serializeAddress(key, "ticketRaffleRandomness", d.ticketRaffleRandomness);
        vm.serializeAddress(key, "ipLicenseManager", address(d.licenses));
        vm.serializeAddress(key, "lottery", address(d.lottery));
        vm.serializeAddress(key, "lotteryRandomness", d.lotteryRandomness);
        vm.serializeAddress(key, "floorPledgeFactory", address(d.pledges));
        vm.serializeAddress(key, "floorSweeper", address(d.sweeper));
        vm.serializeAddress(key, "weth", d.weth);
        vm.serializeAddress(key, "flashLender", d.lender);
        vm.serializeAddress(key, "vrfCoordinator", d.vrfCoordinator);
        vm.serializeAddress(key, "guardian", d.guardian);
        vm.serializeAddress(key, "governor", d.governor);
        vm.serializeAddress(key, "timelock", d.timelock);
        vm.serializeUint(key, "timelockDelay", d.timelockDelay);
        // the block to start reading events from; the app, the keeper and the checks need it
        vm.serializeUint(key, "deployBlock", d.deployBlock);
        vm.writeJson(vm.serializeAddress(key, "owner", owner), deploymentPath());
    }

    function _read() internal view returns (Deployment memory d, address owner) {
        string memory json = vm.readFile(deploymentPath());
        d.treasury = Treasury(payable(json.readAddress(".treasury")));
        d.marketplace = Marketplace(json.readAddress(".marketplace"));
        d.engine = BuybackEngine(json.readAddress(".buybackEngine"));
        d.vault = Vault(json.readAddress(".vault"));
        d.prediction = PredictionMarket(json.readAddress(".predictionMarket"));
        d.points = Points(json.readAddress(".points"));
        d.raffle = VaultRaffle(json.readAddress(".vaultRaffle"));
        d.games = Games(json.readAddress(".games"));
        d.salesOracle = SalesFloorOracle(json.readAddress(".salesFloorOracle"));
        d.pushOracle = PushFloorOracle(json.readAddress(".pushFloorOracle"));
        d.randomness = json.readAddress(".randomness");
        d.gamesRandomness = json.readAddress(".gamesRandomness");
        d.vaultRandomness = json.readAddress(".vaultRandomness");
        d.ticketRaffle = TicketRaffle(json.readAddress(".ticketRaffle"));
        d.ticketRaffleRandomness = json.readAddress(".ticketRaffleRandomness");
        d.licenses = IPLicenseManager(json.readAddress(".ipLicenseManager"));
        d.lottery = Lottery(json.readAddress(".lottery"));
        d.lotteryRandomness = json.readAddress(".lotteryRandomness");
        d.pledges = FloorPledgeFactory(json.readAddress(".floorPledgeFactory"));
        d.sweeper = FloorSweeper(payable(json.readAddress(".floorSweeper")));
        d.weth = json.readAddress(".weth");
        d.lender = json.readAddress(".flashLender");
        d.vrfCoordinator = json.readAddress(".vrfCoordinator");
        d.guardian = json.readAddress(".guardian");
        d.governor = json.readAddress(".governor");
        d.timelock = json.readAddress(".timelock");
        d.timelockDelay = json.readUint(".timelockDelay");
        d.deployBlock = json.readUint(".deployBlock");
        owner = json.readAddress(".owner");
    }
}
