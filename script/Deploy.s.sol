// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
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
import {FloorSweeper, IFlashLender} from "../src/periphery/FloorSweeper.sol";
import {SalesFloorOracle} from "../src/oracles/SalesFloorOracle.sol";
import {PushFloorOracle} from "../src/oracles/PushFloorOracle.sol";
import {ChainlinkVRFRandomness, IVRFCoordinatorV2Plus} from "../src/randomness/ChainlinkVRFRandomness.sol";
import {IRandomnessProvider, IRandomnessConsumer, IWETH} from "../src/interfaces/IFloorGuard.sol";
import {MockRandomness} from "../test/mocks/MockRandomness.sol";
import {MockWETH} from "../test/mocks/MockWETH.sol";

/// @notice Deploys and wires the protocol, checks the result, and writes the addresses to
///         `deployments/<chainId>.json`. A part that was not deployed is written as the zero address.
///
/// On a network where ETH is worth something the script refuses to run without a public delay on every
/// owner action (`TIMELOCK_DELAY` of two days or more), an `OWNER` that is a contract, such as a
/// multisig, and real randomness. There is no switch to turn that off. Local chains and the two test
/// networks named below are exempt.
///
/// Environment:
///   PROFILE            "core": floor bids, pledges, the vault and its raffle. "full": also the
///                      marketplace, prediction markets, games, lottery, ticket raffles and licences.
///                      Default: core on a real network, full on a test network.
///   OWNER              who controls the protocol (default: the deployer, on test networks only).
///                      Ownership is two-step: finish the handover with script/AcceptOwnership.s.sol.
///   TIMELOCK_DELAY     in seconds. An OpenZeppelin TimelockController with OWNER as its only proposer
///                      and executor becomes the owner of every contract, so each owner action waits out
///                      the delay in public first.
///   GUARDIAN           may lower or pause a bid at once, never raise one (default: OWNER)
///   VRF_COORDINATOR    Chainlink VRF v2.5 coordinator. Required with VRF_KEY_HASH and VRF_SUB_ID on
///                      public networks. On a local chain (31337) a mock provider is deployed instead.
///   WETH, FLASH_LENDER only for networks this script does not know
contract Deploy is Script {
    uint256 internal constant POINTS_PER_ETH_OF_FEES = 2_500e18;
    uint256 internal constant MIN_TIMELOCK = 2 days;
    uint256 internal constant LOCAL = 31_337;
    uint256 internal constant SEPOLIA = 11_155_111;
    uint256 internal constant BASE_SEPOLIA = 84_532;
    /// @dev Morpho Blue has the same address on Ethereum, Base and both test networks.
    address internal constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;

    struct Deployment {
        Treasury treasury;
        SalesFloorOracle salesOracle;
        PushFloorOracle pushOracle;
        Marketplace marketplace;
        Vault vault;
        BuybackEngine engine;
        PredictionMarket prediction;
        Points points;
        VaultRaffle raffle;
        Games games;
        TicketRaffle ticketRaffle;
        Lottery lottery;
        address lotteryRandomness;
        IPLicenseManager licenses;
        FloorPledgeFactory pledges;
        FloorSweeper sweeper;
        address randomness;
        address gamesRandomness;
        address vaultRandomness;
        address ticketRaffleRandomness;
        address timelock;
        address guardian;
        address weth;
    }

    function run() external {
        address vrfCoordinator = vm.envOr("VRF_COORDINATOR", address(0));
        uint256 timelockDelay = vm.envOr("TIMELOCK_DELAY", uint256(0));
        bool real = isRealNetwork(block.chainid);
        bool full = isFull(vm.envOr("PROFILE", string(real ? "core" : "full")));

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        address owner = vm.envOr("OWNER", deployer);
        checkSafety(real, block.chainid == LOCAL, owner, timelockDelay, vrfCoordinator);

        Deployment memory d;
        d.guardian = vm.envOr("GUARDIAN", owner);
        d.weth = _weth();
        if (timelockDelay != 0) {
            address[] memory controllers = new address[](1);
            controllers[0] = owner;
            d.timelock = address(new TimelockController(timelockDelay, controllers, controllers, address(0)));
            owner = d.timelock;
        }
        _core(d, deployer, owner, vrfCoordinator);
        if (full) _modules(d, deployer, owner, vrfCoordinator);
        if (owner != deployer) _handOver(d, owner);
        vm.stopBroadcast();

        check(d, deployer, owner);
        _write(d, owner);
    }

    // ------------------------------------------------------------------ rules

    function isRealNetwork(uint256 chainId) public pure returns (bool) {
        return chainId != LOCAL && chainId != SEPOLIA && chainId != BASE_SEPOLIA;
    }

    function isFull(string memory profile) public pure returns (bool) {
        bytes32 h = keccak256(bytes(profile));
        require(h == keccak256("core") || h == keccak256("full"), "PROFILE must be core or full");
        return h == keccak256("full");
    }

    function checkSafety(bool real, bool local, address owner, uint256 timelockDelay, address vrfCoordinator)
        public
        view
    {
        require(local || vrfCoordinator != address(0), "VRF_COORDINATOR required");
        if (!real) return;
        require(timelockDelay >= MIN_TIMELOCK, "real network: TIMELOCK_DELAY of at least 2 days required");
        require(owner.code.length != 0, "real network: OWNER must be a contract, such as a multisig");
    }

    // ------------------------------------------------------------------ deployment

    /// @dev What the floor needs: budgets, the bid, the vault with its daily draw and players' raffle,
    ///      pledges, and the sweeper.
    function _core(Deployment memory d, address deployer, address owner, address vrfCoordinator) private {
        d.treasury = new Treasury(deployer);
        d.salesOracle = new SalesFloorOracle(deployer);
        d.vault = new Vault(deployer, d.treasury, d.salesOracle);
        d.engine = new BuybackEngine(deployer, d.treasury, d.vault);
        d.points = new Points(deployer);
        d.raffle = new VaultRaffle(deployer, d.points, address(d.vault), IRandomnessProvider(address(0)));
        d.pledges = new FloorPledgeFactory(d.treasury, IWETH(d.weth));
        address lender = vm.envOr("FLASH_LENDER", MORPHO.code.length != 0 ? MORPHO : address(0));
        d.sweeper = new FloorSweeper(address(d.engine), IWETH(d.weth), IFlashLender(lender));

        // Each VRF adapter serves one consumer and must be added to the VRF subscription. The Vault's
        // makes one request a day, for its unlock draw.
        d.randomness = _randomness(vrfCoordinator, owner, address(d.raffle));
        d.vaultRandomness = vrfCoordinator == address(0)
            ? d.randomness
            : _randomness(vrfCoordinator, owner, address(d.vault));

        d.treasury.setSpender(address(d.engine));
        d.vault.setEngine(address(d.engine));
        d.vault.setRaffle(d.raffle);
        d.vault.setRandomness(IRandomnessProvider(d.vaultRandomness));
        d.raffle.setRandomness(IRandomnessProvider(d.randomness));
        d.points.setRaffle(address(d.raffle));
        d.engine.setSaleRecorder(d.salesOracle);
        d.engine.setGuardian(d.guardian);
        d.salesOracle.setReporter(address(d.engine), true);
    }

    /// @dev Everything that is optional. Each one only ever adds to budgets or earns points.
    function _modules(Deployment memory d, address deployer, address owner, address vrfCoordinator) private {
        d.pushOracle = new PushFloorOracle(deployer);
        d.marketplace = new Marketplace(deployer, d.treasury);
        d.prediction = new PredictionMarket(deployer, d.treasury, d.pushOracle);
        d.games = new Games(deployer, d.treasury, IRandomnessProvider(address(0)));
        d.ticketRaffle = new TicketRaffle(deployer, d.treasury, IRandomnessProvider(address(0)));
        d.licenses = new IPLicenseManager(deployer, d.vault, d.treasury);
        d.lottery = new Lottery(deployer, d.treasury, IRandomnessProvider(address(0)));

        d.gamesRandomness = vrfCoordinator == address(0)
            ? d.randomness
            : _randomness(vrfCoordinator, owner, address(d.games));
        d.ticketRaffleRandomness = _randomness(vrfCoordinator, owner, address(d.ticketRaffle));
        d.lotteryRandomness = _randomness(vrfCoordinator, owner, address(d.lottery));
        d.games.setRandomness(IRandomnessProvider(d.gamesRandomness));
        d.ticketRaffle.setRandomness(IRandomnessProvider(d.ticketRaffleRandomness));
        d.lottery.setRandomness(IRandomnessProvider(d.lotteryRandomness));

        d.marketplace.setSaleRecorder(d.salesOracle);
        d.salesOracle.setReporter(address(d.marketplace), true);
        d.points.setRate(address(d.marketplace), POINTS_PER_ETH_OF_FEES);
        d.points.setRate(address(d.prediction), POINTS_PER_ETH_OF_FEES);
        d.points.setRate(address(d.games), POINTS_PER_ETH_OF_FEES);
        d.marketplace.setPoints(d.points);
        d.prediction.setPoints(d.points);
        d.games.setPoints(d.points);
    }

    function _handOver(Deployment memory d, address owner) private {
        address[] memory owned = ownedContracts(d);
        for (uint256 i; i < owned.length; ++i) {
            if (owned[i] != address(0)) Ownable2Step(owned[i]).transferOwnership(owner);
        }
    }

    /// @notice Every contract that has an owner. The pledge factory, pledges and the sweeper have none.
    function ownedContracts(Deployment memory d) public pure returns (address[] memory owned) {
        owned = new address[](13);
        owned[0] = address(d.treasury);
        owned[1] = address(d.salesOracle);
        owned[2] = address(d.pushOracle);
        owned[3] = address(d.marketplace);
        owned[4] = address(d.vault);
        owned[5] = address(d.engine);
        owned[6] = address(d.prediction);
        owned[7] = address(d.points);
        owned[8] = address(d.raffle);
        owned[9] = address(d.games);
        owned[10] = address(d.ticketRaffle);
        owned[11] = address(d.licenses);
        owned[12] = address(d.lottery);
    }

    // ------------------------------------------------------------------ checks

    /// @notice Reverts unless every contract points where it should and is on its way to `owner`.
    function check(Deployment memory d, address deployer, address owner) public view {
        require(d.treasury.spender() == address(d.engine), "treasury spender");
        require(address(d.engine.treasury()) == address(d.treasury), "engine treasury");
        require(address(d.engine.vault()) == address(d.vault), "engine vault");
        require(address(d.engine.saleRecorder()) == address(d.salesOracle), "engine recorder");
        require(d.engine.guardian() == d.guardian, "engine guardian");
        require(d.vault.engine() == address(d.engine), "vault engine");
        require(address(d.vault.raffle()) == address(d.raffle), "vault raffle");
        require(address(d.vault.randomness()) == d.vaultRandomness, "vault randomness");
        require(address(d.vault.oracle()) == address(d.salesOracle), "vault oracle");
        require(address(d.raffle.randomness()) == d.randomness, "raffle randomness");
        require(d.points.raffle() == address(d.raffle), "points raffle");
        require(address(d.pledges.treasury()) == address(d.treasury), "pledge treasury");
        require(address(d.pledges.weth()) == d.weth && d.weth.code.length != 0, "pledge weth");
        require(d.sweeper.engine() == address(d.engine), "sweeper engine");
        address[] memory owned = ownedContracts(d);
        for (uint256 i; i < owned.length; ++i) {
            if (owned[i] == address(0)) continue;
            require(Ownable(owned[i]).owner() == deployer, "owner before the handover");
            if (owner != deployer) require(Ownable2Step(owned[i]).pendingOwner() == owner, "handover");
        }
    }

    // ------------------------------------------------------------------ helpers

    function _weth() private returns (address weth) {
        if (block.chainid == LOCAL) return address(new MockWETH());
        if (block.chainid == 1) {
            weth = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
        } else if (block.chainid == SEPOLIA) {
            weth = 0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14;
        } else if (block.chainid == BASE_SEPOLIA || block.chainid == 8453 || block.chainid == 10) {
            weth = 0x4200000000000000000000000000000000000006;
        } else {
            weth = vm.envAddress("WETH");
        }
        require(weth.code.length != 0, "no WETH at that address");
    }

    function _randomness(address vrfCoordinator, address owner, address consumer) private returns (address) {
        if (vrfCoordinator == address(0)) return address(new MockRandomness());
        return address(
            new ChainlinkVRFRandomness(
                owner,
                IVRFCoordinatorV2Plus(vrfCoordinator),
                IRandomnessConsumer(consumer),
                vm.envBytes32("VRF_KEY_HASH"),
                vm.envUint("VRF_SUB_ID")
            )
        );
    }

    function _write(Deployment memory d, address owner) private {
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
        vm.serializeAddress(key, "guardian", d.guardian);
        vm.serializeAddress(key, "timelock", d.timelock);
        // the block to start reading events from; the app and the keeper need it
        vm.serializeUint(key, "deployBlock", block.number);
        string memory json = vm.serializeAddress(key, "owner", owner);
        string memory path = string.concat("deployments/", vm.toString(block.chainid), ".json");
        vm.writeJson(json, path);
        console2.log("Deployment written to", path);
    }
}
