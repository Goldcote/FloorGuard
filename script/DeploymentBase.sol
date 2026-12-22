// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script} from "forge-std/Script.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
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
import {FloorSweeper} from "../src/periphery/FloorSweeper.sol";
import {SalesFloorOracle} from "../src/oracles/SalesFloorOracle.sol";
import {PushFloorOracle} from "../src/oracles/PushFloorOracle.sol";
import {ChainlinkVRFRandomness} from "../src/randomness/ChainlinkVRFRandomness.sol";

/// @notice What a deployment consists of, how it is written to `deployments/<chainId>.json` and read back,
///         and the checks that every part points where it should. Deploy, AcceptOwnership and
///         CheckDeployment all use the same ones.
abstract contract DeploymentBase is Script {
    using stdJson for string;

    uint256 internal constant POINTS_PER_ETH_OF_FEES = 2_500e18;
    uint256 internal constant MIN_TIMELOCK = 2 days;
    uint256 internal constant LOCAL = 31_337;
    uint256 internal constant ETHEREUM = 1;
    uint256 internal constant SEPOLIA = 11_155_111;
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
    }

    function _checkControl(Deployment memory d, address owner) private view {
        bool real = isRealNetwork(block.chainid);
        require(!real || !isPlainKey(d.governor), "real network: OWNER must be a multisig");
        if (d.timelock == address(0)) {
            require(!real, "real network: no timelock");
            require(owner == d.governor, "owner");
        } else {
            require(owner == d.timelock, "the timelock is not the owner");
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

    /// @dev Whether `owner` still has to accept `part`.
    function _waiting(address part, address owner) internal view returns (bool) {
        return Ownable(part).owner() != owner && Ownable2Step(part).pendingOwner() == owner;
    }

    function _isMock(Deployment memory d, address part) internal pure returns (bool) {
        return part == d.vaultRandomness || part == d.randomness || part == d.gamesRandomness
            || part == d.ticketRaffleRandomness || part == d.lotteryRandomness;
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
        }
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
        d.deployBlock = json.readUint(".deployBlock");
        owner = json.readAddress(".owner");
    }
}
