// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {DeploymentBase} from "./DeploymentBase.sol";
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
import {IRandomnessProvider} from "../src/interfaces/IFloorGuard.sol";
import {MockRandomness} from "../test/mocks/MockRandomness.sol";
import {MockWETH} from "../test/mocks/MockWETH.sol";

/// @notice Deploys and wires the protocol, checks the result, and with `--broadcast` writes the addresses
///         to `deployments/<chainId>.json`. A part that was not deployed is written as the zero address.
///
/// On a network where ETH is worth something the script refuses to run without a public delay on every
/// owner action (`TIMELOCK_DELAY` of two days or more), an `OWNER` that is a contract, such as a
/// multisig, and Chainlink's own randomness, and it deploys the core only. There is no switch to turn that
/// off. Local chains and the two test networks named in DeploymentBase are exempt.
///
/// The file is written before the transactions are sent, and the deployer keeps its powers until the new
/// owner accepts. So finish with script/AcceptOwnership.s.sol, which checks the contracts as they are on
/// the chain, and what the deployer did with them, before it accepts anything. Then run
/// script/CheckDeployment.s.sol, because the deployer can still act until the moment of acceptance, and
/// put no money in before it is satisfied.
///
/// Environment:
///   PROFILE            "core": budgets, floor bids, the vault, pledges and the sweeper. "full": also the
///                      marketplace, points and raffles, prediction markets, games, lottery, ticket raffles
///                      and licences. Default: full on a test network. A real network gets the core.
///   OWNER              who controls the protocol (default: the deployer, on test networks only).
///   TIMELOCK_DELAY     in seconds. An OpenZeppelin TimelockController with OWNER as its only proposer
///                      and executor becomes the owner of every contract, so each owner action waits out
///                      the delay in public first.
///   VAULT_RAFFLE       "never": the vault gives up having a raffle, for good. NFTs then leave it only by
///                      public auction, whoever the owner is, and raffles and the players' share can never
///                      be added to this deployment. "later": the owner can still name a raffle, once, and
///                      so decide where prizes go. Has to be chosen on a real network; on others the
///                      default is later. The full profile brings its own raffle.
///   GUARDIAN           may lower or pause a bid at once, never raise one (default: OWNER)
///   VRF_KEY_HASH, VRF_SUB_ID   Chainlink VRF v2.5, required on public networks. On a local chain (31337)
///                      a mock provider is deployed instead.
///   VRF_COORDINATOR, WETH, FLASH_LENDER   only for networks this script does not know
contract Deploy is DeploymentBase {
    function run() external {
        bool real = isRealNetwork(block.chainid);
        bool local = block.chainid == LOCAL;
        bool full = isFullProfile(vm.envOr("PROFILE", string(real ? "core" : "full")));
        bool noRaffle = givesUpRaffle(vm.envOr("VAULT_RAFFLE", string("")), real, full);
        uint256 timelockDelay = vm.envOr("TIMELOCK_DELAY", uint256(0));

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        Deployment memory d;
        d.deployBlock = block.number;
        d.deployer = deployer;
        d.governor = vm.envOr("OWNER", deployer);
        d.guardian = vm.envOr("GUARDIAN", d.governor);
        d.vrfCoordinator =
            local ? address(0) : vm.envOr("VRF_COORDINATOR", officialCoordinator(block.chainid));
        checkSafety(real, local, full, d.governor, timelockDelay, d.vrfCoordinator);
        if (!local) {
            d.vrfKeyHash = vm.envBytes32("VRF_KEY_HASH");
            d.vrfSubscription = vm.envUint("VRF_SUB_ID");
        }

        d.weth = _weth();
        d.lender = _lender();
        address owner = d.governor;
        if (timelockDelay != 0) {
            address[] memory controllers = new address[](1);
            controllers[0] = d.governor;
            d.timelockDelay = timelockDelay;
            d.timelock = _make(
                d,
                type(TimelockController).creationCode,
                abi.encode(timelockDelay, controllers, controllers, address(0))
            );
            owner = d.timelock;
        }
        _core(d, deployer, owner);
        if (noRaffle) d.vault.renounceRaffle();
        if (full) _modules(d, deployer, owner);
        if (owner != deployer) _handOver(d, deployer, owner);
        vm.stopBroadcast();

        check(d, owner);
        checkCode(d, owner);
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast)) {
            _write(d, owner);
            console2.log("Deployment written to", deploymentPath());
        } else {
            console2.log("Dry run: nothing was sent or written.");
        }
    }

    // ------------------------------------------------------------------ rules

    function isFullProfile(string memory profile) public pure returns (bool) {
        bytes32 h = keccak256(bytes(profile));
        require(h == keccak256("core") || h == keccak256("full"), "PROFILE must be core or full");
        return h == keccak256("full");
    }

    /// @notice Whether the vault gives up having a raffle. It cannot be undone either way, so on a real
    ///         network there is no default.
    function givesUpRaffle(string memory choice, bool real, bool full) public pure returns (bool) {
        if (bytes(choice).length == 0) {
            require(!real, "real network: VAULT_RAFFLE must be never or later");
            return false;
        }
        bytes32 h = keccak256(bytes(choice));
        require(h == keccak256("never") || h == keccak256("later"), "VAULT_RAFFLE must be never or later");
        require(!full || h == keccak256("later"), "PROFILE full has a raffle: VAULT_RAFFLE cannot be never");
        return h == keccak256("never");
    }

    function checkSafety(
        bool real,
        bool local,
        bool full,
        address governor,
        uint256 timelockDelay,
        address vrfCoordinator
    ) public view {
        require(local || vrfCoordinator != address(0), "VRF_COORDINATOR required");
        if (!real) return;
        require(!full, "real network: PROFILE must be core");
        require(timelockDelay >= MIN_TIMELOCK, "real network: TIMELOCK_DELAY of at least 2 days required");
        require(!isOneKey(governor), "real network: OWNER must be a multisig");
    }

    // ------------------------------------------------------------------ deployment

    /// @dev Builds a contract where `builtAt` says, through the factory that all networks share. It is called
    ///      directly, because `new X{salt: ...}` in a script goes through it on some networks and not on others.
    ///      Somebody who copies one of these transactions can only build the very same contract; the deployment
    ///      then stops and has to be started again.
    function _make(Deployment memory d, bytes memory code, bytes memory args) private returns (address at) {
        at = builtAt(d.deployBlock, code, args);
        (bool ok,) = CREATE2_FACTORY.call(abi.encodePacked(d.deployBlock, code, args));
        require(ok && at.code.length != 0, "the factory did not build the contract");
    }

    /// @dev What the floor needs: budgets, the bid, the vault with its daily draw, pledges, the sweeper. No
    ///      raffle, so until the owner names one, public auctions are the only way out of the vault.
    function _core(Deployment memory d, address deployer, address owner) private {
        bytes memory by = abi.encode(deployer);
        d.treasury = Treasury(payable(_make(d, type(Treasury).creationCode, by)));
        d.salesOracle = SalesFloorOracle(_make(d, type(SalesFloorOracle).creationCode, by));
        d.vault = Vault(_make(d, type(Vault).creationCode, abi.encode(deployer, d.treasury, d.salesOracle)));
        d.engine = BuybackEngine(
            _make(d, type(BuybackEngine).creationCode, abi.encode(deployer, d.treasury, d.vault))
        );
        d.pledges = FloorPledgeFactory(
            _make(d, type(FloorPledgeFactory).creationCode, abi.encode(d.treasury, d.weth))
        );
        d.sweeper = FloorSweeper(
            payable(_make(d, type(FloorSweeper).creationCode, abi.encode(d.engine, d.weth, d.lender)))
        );
        // One request a day, for the unlock draw. Each VRF adapter serves one consumer and must be added to
        // the VRF subscription.
        d.vaultRandomness = _randomness(d, owner, address(d.vault));

        d.treasury.setSpender(address(d.engine));
        d.vault.setEngine(address(d.engine));
        d.vault.setRandomness(IRandomnessProvider(d.vaultRandomness));
        d.engine.setSaleRecorder(d.salesOracle);
        d.engine.setGuardian(d.guardian);
        d.salesOracle.setReporter(address(d.engine), true);
    }

    /// @dev Everything that is optional. Each one adds to budgets or earns points.
    function _modules(Deployment memory d, address deployer, address owner) private {
        bytes memory by = abi.encode(deployer);
        bytes memory usual = abi.encode(deployer, d.treasury);
        bytes memory drawing = abi.encode(deployer, d.treasury, address(0)); // randomness comes below
        d.points = Points(_make(d, type(Points).creationCode, by));
        d.raffle = VaultRaffle(
            _make(d, type(VaultRaffle).creationCode, abi.encode(deployer, d.points, d.vault, address(0)))
        );
        d.pushOracle = PushFloorOracle(_make(d, type(PushFloorOracle).creationCode, by));
        d.marketplace = Marketplace(_make(d, type(Marketplace).creationCode, usual));
        d.prediction = PredictionMarket(
            _make(d, type(PredictionMarket).creationCode, abi.encode(deployer, d.treasury, d.pushOracle))
        );
        d.games = Games(_make(d, type(Games).creationCode, drawing));
        d.ticketRaffle = TicketRaffle(_make(d, type(TicketRaffle).creationCode, drawing));
        d.licenses = IPLicenseManager(
            _make(d, type(IPLicenseManager).creationCode, abi.encode(deployer, d.vault, d.treasury))
        );
        d.lottery = Lottery(_make(d, type(Lottery).creationCode, drawing));

        d.randomness = _randomness(d, owner, address(d.raffle));
        d.gamesRandomness = _randomness(d, owner, address(d.games));
        d.ticketRaffleRandomness = _randomness(d, owner, address(d.ticketRaffle));
        d.lotteryRandomness = _randomness(d, owner, address(d.lottery));
        d.raffle.setRandomness(IRandomnessProvider(d.randomness));
        d.games.setRandomness(IRandomnessProvider(d.gamesRandomness));
        d.ticketRaffle.setRandomness(IRandomnessProvider(d.ticketRaffleRandomness));
        d.lottery.setRandomness(IRandomnessProvider(d.lotteryRandomness));

        d.vault.setRaffle(d.raffle);
        d.points.setRaffle(address(d.raffle));
        d.marketplace.setSaleRecorder(d.salesOracle);
        d.salesOracle.setReporter(address(d.marketplace), true);
        d.points.setRate(address(d.marketplace), POINTS_PER_ETH_OF_FEES);
        d.points.setRate(address(d.prediction), POINTS_PER_ETH_OF_FEES);
        d.points.setRate(address(d.games), POINTS_PER_ETH_OF_FEES);
        d.marketplace.setPoints(d.points);
        d.prediction.setPoints(d.points);
        d.games.setPoints(d.points);
    }

    function _handOver(Deployment memory d, address deployer, address owner) private {
        (address[] memory owned,) = ownedContracts(d);
        for (uint256 i; i < owned.length; ++i) {
            if (block.chainid == LOCAL && _isMock(d, owned[i])) continue;
            // the VRF adapters belong to the new owner from the start
            if (Ownable(owned[i]).owner() == deployer) Ownable2Step(owned[i]).transferOwnership(owner);
        }
    }

    // ------------------------------------------------------------------ helpers

    function _weth() private returns (address weth) {
        if (block.chainid == LOCAL) return address(new MockWETH());
        weth = officialWeth(block.chainid);
        if (weth == address(0)) weth = vm.envAddress("WETH");
        require(weth.code.length != 0, "no WETH at that address");
    }

    function _lender() private view returns (address) {
        if (MORPHO.code.length != 0) return MORPHO;
        return block.chainid == LOCAL ? address(0) : vm.envOr("FLASH_LENDER", address(0));
    }

    /// @dev On a local chain every consumer shares one mock, which anyone can answer.
    function _randomness(Deployment memory d, address owner, address consumer) private returns (address) {
        if (d.vrfCoordinator == address(0)) {
            // the lottery and the ticket raffle share theirs with nobody, so a tester can answer them apart
            bool own = consumer == address(d.ticketRaffle) || consumer == address(d.lottery);
            return d.vaultRandomness == address(0) || own ? address(new MockRandomness()) : d.vaultRandomness;
        }
        return _make(
            d,
            type(ChainlinkVRFRandomness).creationCode,
            abi.encode(owner, d.vrfCoordinator, consumer, d.vrfKeyHash, d.vrfSubscription)
        );
    }
}
