// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, Vm} from "forge-std/Test.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {DeploymentBase} from "../script/DeploymentBase.sol";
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
import {MockWETH} from "./mocks/MockWETH.sol";

/// @notice The rules that keep a public deployment from ending up with an instantly powerful owner.
contract DeployRulesTest is Test {
    Deploy internal script;
    address internal multisig;
    address internal constant VRF = address(0xc0de);

    function setUp() public {
        script = new Deploy();
        multisig = address(new Treasury(address(this))); // any contract will do
    }

    /// Anything not on the short list of local and test networks counts as real, unknown ones included.
    function test_onlyKnownTestNetworksAreExempt() public view {
        assertFalse(script.isRealNetwork(31_337));
        assertFalse(script.isRealNetwork(84_532));
        assertFalse(script.isRealNetwork(11_155_111));
        assertTrue(script.isRealNetwork(1));
        assertTrue(script.isRealNetwork(8_453));
        assertTrue(script.isRealNetwork(777));
    }

    function test_realNetworksNeedADelayAMultisigAndTheCoreOnly() public {
        vm.expectRevert("VRF_COORDINATOR required");
        script.checkSafety(true, false, false, multisig, 2 days, address(0));
        vm.expectRevert("real network: PROFILE must be core");
        script.checkSafety(true, false, true, multisig, 2 days, VRF);
        vm.expectRevert("real network: TIMELOCK_DELAY of at least 2 days required");
        script.checkSafety(true, false, false, multisig, 0, VRF);
        vm.expectRevert("real network: TIMELOCK_DELAY of at least 2 days required");
        script.checkSafety(true, false, false, multisig, 2 days - 1, VRF);
        vm.expectRevert("real network: OWNER must be a contract, such as a multisig");
        script.checkSafety(true, false, false, makeAddr("a plain key"), 2 days, VRF);
        script.checkSafety(true, false, false, multisig, 2 days, VRF);
    }

    /// Since EIP-7702 a plain key can carry a pointer to code. It is still one key.
    function test_aDelegatedKeyIsNotAMultisig() public {
        address key = makeAddr("a delegated key");
        vm.etch(key, abi.encodePacked(hex"ef0100", multisig));
        assertEq(key.code.length, 23);
        assertTrue(script.isPlainKey(key));
        vm.expectRevert("real network: OWNER must be a contract, such as a multisig");
        script.checkSafety(true, false, false, key, 2 days, VRF);
        assertFalse(script.isPlainKey(multisig));
    }

    function test_testNetworksOnlyNeedRandomness() public {
        address key = makeAddr("a plain key");
        vm.expectRevert("VRF_COORDINATOR required");
        script.checkSafety(false, false, true, key, 0, address(0));
        script.checkSafety(false, false, true, key, 0, VRF);
        script.checkSafety(false, true, true, key, 0, address(0)); // a local chain gets a mock
    }

    function test_profiles() public {
        assertTrue(script.isFullProfile("full"));
        assertFalse(script.isFullProfile("core"));
        vm.expectRevert("PROFILE must be core or full");
        script.isFullProfile("Core");
    }
}

/// @notice Builds what Deploy builds with one wire broken, and expects the check to name it.
contract DeployCheckTest is Test {
    Deploy internal script;
    address internal multisig;
    address internal evil = makeAddr("evil");
    address internal coordinator = makeAddr("coordinator");
    string internal broken; // the wire that is broken in this build

    /// A real network this script does not know, so any coordinator and lender may be named.
    uint256 internal constant SOMEWHERE = 777;

    function setUp() public {
        vm.chainId(SOMEWHERE);
        script = new Deploy();
        multisig = address(new Treasury(address(this)));
    }

    function _is(string memory wire) internal view returns (bool) {
        return keccak256(bytes(broken)) == keccak256(bytes(wire));
    }

    function _vrf(address owner, address consumer, address coordinator_) internal returns (address) {
        return address(
            new ChainlinkVRFRandomness(
                owner,
                IVRFCoordinatorV2Plus(coordinator_),
                IRandomnessConsumer(consumer),
                "key",
                _is("vault randomness: subscription") ? 0 : 1
            )
        );
    }

    function _build(bool full) internal returns (DeploymentBase.Deployment memory d, address owner) {
        address me = address(this);
        address[] memory who = new address[](1);
        who[0] = _is("timelock: roles") ? evil : multisig;
        d.governor = _is("real network: OWNER must be a multisig") ? makeAddr("a plain key") : multisig;
        if (!_is("real network: no timelock")) {
            d.timelock =
                address(new TimelockController(_is("timelock: delay") ? 1 : 2 days, who, who, address(0)));
        }
        owner = d.timelock == address(0) ? multisig : d.timelock;
        d.guardian = multisig;
        d.vrfCoordinator = coordinator;
        d.weth = address(new MockWETH());
        d.treasury = new Treasury(me);
        Treasury wrong = new Treasury(evil);
        d.salesOracle = new SalesFloorOracle(me);
        d.vault = new Vault(me, _is("vault: treasury") ? wrong : d.treasury, d.salesOracle);
        d.engine = new BuybackEngine(me, _is("engine: treasury") ? wrong : d.treasury, d.vault);
        d.pledges = new FloorPledgeFactory(
            _is("pledges: treasury") ? wrong : d.treasury, IWETH(_is("pledges: weth") ? evil : d.weth)
        );
        d.sweeper = new FloorSweeper(
            _is("sweeper: engine") ? evil : address(d.engine),
            IWETH(_is("sweeper: weth") ? evil : d.weth),
            IFlashLender(_is("sweeper: lender") ? evil : address(0))
        );
        d.vaultRandomness = _vrf(
            _is("vault randomness: not the owner's") ? evil : owner,
            _is("vault randomness: consumer") ? evil : address(d.vault),
            _is("vault randomness: coordinator") ? evil : coordinator
        );
        if (!_is("treasury: spender")) d.treasury.setSpender(address(d.engine));
        if (!_is("vault: engine")) d.vault.setEngine(address(d.engine));
        if (!_is("vault: randomness")) d.vault.setRandomness(IRandomnessProvider(d.vaultRandomness));
        if (_is("vault: oracle")) d.vault.setOracle(new PushFloorOracle(evil));
        if (!_is("engine: sale recorder")) d.engine.setSaleRecorder(d.salesOracle);
        if (!_is("engine: guardian")) d.engine.setGuardian(d.guardian);
        if (!_is("sales oracle: engine does not report")) {
            d.salesOracle.setReporter(address(d.engine), true);
        }
        // a raffle nobody mentioned would be a second way out of the vault
        if (_is("vault: raffle")) {
            d.vault
                .setRaffle(
                    new VaultRaffle(evil, new Points(evil), address(d.vault), IRandomnessProvider(evil))
                );
        }
        if (full) _modules(d, owner, wrong);
        (address[] memory owned, string[] memory names) = script.ownedContracts(d);
        for (uint256 i; i < owned.length; ++i) {
            if (_is(string.concat(names[i], ": not the owner's"))) continue;
            if (Ownable2Step(owned[i]).owner() == me) Ownable2Step(owned[i]).transferOwnership(owner);
        }
    }

    function _modules(DeploymentBase.Deployment memory d, address owner, Treasury wrong) internal {
        address me = address(this);
        d.points = new Points(me);
        d.raffle = new VaultRaffle(
            me,
            _is("vault raffle: points") ? new Points(evil) : d.points,
            _is("vault raffle: vault") ? evil : address(d.vault),
            IRandomnessProvider(address(0))
        );
        d.pushOracle = new PushFloorOracle(me);
        d.marketplace = new Marketplace(me, _is("marketplace: treasury") ? wrong : d.treasury);
        d.prediction = new PredictionMarket(
            me,
            _is("prediction market: treasury") ? wrong : d.treasury,
            _is("prediction market: oracle") ? new PushFloorOracle(evil) : d.pushOracle
        );
        IRandomnessProvider none = IRandomnessProvider(address(0));
        d.games = new Games(me, _is("games: treasury") ? wrong : d.treasury, none);
        d.ticketRaffle = new TicketRaffle(me, _is("ticket raffle: treasury") ? wrong : d.treasury, none);
        d.lottery = new Lottery(me, _is("lottery: treasury") ? wrong : d.treasury, none);
        d.licenses = new IPLicenseManager(
            me,
            _is("licences: vault") ? new Vault(evil, wrong, d.salesOracle) : d.vault,
            _is("licences: treasury") ? wrong : d.treasury
        );
        d.randomness = _vrf(owner, _is("raffle randomness: consumer") ? evil : address(d.raffle), coordinator);
        d.gamesRandomness = _vrf(owner, address(d.games), coordinator);
        d.ticketRaffleRandomness = _vrf(owner, address(d.ticketRaffle), coordinator);
        d.lotteryRandomness = _vrf(owner, address(d.lottery), coordinator);
        IRandomnessProvider bad = IRandomnessProvider(evil);
        d.raffle.setRandomness(_is("vault raffle: randomness") ? bad : IRandomnessProvider(d.randomness));
        d.games.setRandomness(_is("games: randomness") ? bad : IRandomnessProvider(d.gamesRandomness));
        d.ticketRaffle
            .setRandomness(
                _is("ticket raffle: randomness") ? bad : IRandomnessProvider(d.ticketRaffleRandomness)
            );
        d.lottery.setRandomness(_is("lottery: randomness") ? bad : IRandomnessProvider(d.lotteryRandomness));
        d.vault.setRaffle(d.raffle);
        if (!_is("points: raffle")) d.points.setRaffle(address(d.raffle));
        if (!_is("marketplace: sale recorder")) d.marketplace.setSaleRecorder(d.salesOracle);
        if (!_is("sales oracle: marketplace does not report")) {
            d.salesOracle.setReporter(address(d.marketplace), true);
        }
        d.points.setRate(address(d.marketplace), 2_500e18);
        d.points.setRate(address(d.prediction), _is("points: rate") ? 2_500e19 : 2_500e18);
        d.points.setRate(address(d.games), 2_500e18);
        d.marketplace.setPoints(d.points);
        d.prediction.setPoints(d.points);
        if (!_is("module: points")) d.games.setPoints(d.points);
    }

    function _expect(string memory wire, bool full) internal {
        broken = wire;
        (DeploymentBase.Deployment memory d, address owner) = _build(full);
        vm.expectRevert(bytes(wire));
        script.check(d, owner);
    }

    function test_acceptsASoundDeployment() public {
        (DeploymentBase.Deployment memory d, address owner) = _build(false);
        script.check(d, owner);
        (address[] memory owned,) = script.ownedContracts(d);
        assertEq(owned.length, 5); // treasury, sales oracle, vault, engine, the vault's randomness
        assertEq(address(d.vault.raffle()), address(0)); // auctions are the only way out
        (d, owner) = _build(true);
        script.check(d, owner);
        (owned,) = script.ownedContracts(d);
        assertEq(owned.length, 18);
    }

    function test_noticesEveryBrokenWireOfTheCore() public {
        string[25] memory wires = [
            "engine: treasury",
            "engine: sale recorder",
            "engine: guardian",
            "treasury: spender",
            "vault: treasury",
            "vault: engine",
            "vault: oracle",
            "vault: raffle",
            "vault: randomness",
            "sales oracle: engine does not report",
            "pledges: treasury",
            "pledges: weth",
            "sweeper: engine",
            "sweeper: weth",
            "sweeper: lender",
            "vault randomness: consumer",
            "vault randomness: coordinator",
            "vault randomness: subscription",
            "vault randomness: not the owner's",
            "treasury: not the owner's",
            "engine: not the owner's",
            "timelock: delay",
            "timelock: roles",
            "real network: no timelock",
            "real network: OWNER must be a multisig"
        ];
        for (uint256 i; i < wires.length; ++i) {
            _expect(wires[i], false);
        }
    }

    function test_noticesEveryBrokenWireOfTheModules() public {
        string[22] memory wires = [
            "marketplace: treasury",
            "prediction market: treasury",
            "games: treasury",
            "ticket raffle: treasury",
            "lottery: treasury",
            "licences: treasury",
            "licences: vault",
            "prediction market: oracle",
            "marketplace: sale recorder",
            "sales oracle: marketplace does not report",
            "vault raffle: points",
            "vault raffle: vault",
            "points: raffle",
            "points: rate",
            "module: points",
            "vault raffle: randomness",
            "games: randomness",
            "ticket raffle: randomness",
            "lottery: randomness",
            "raffle randomness: consumer",
            "points: not the owner's",
            "licences: not the owner's"
        ];
        for (uint256 i; i < wires.length; ++i) {
            _expect(wires[i], true);
        }
    }

    /// On the networks it knows, the script accepts Chainlink's own coordinator and nothing else.
    function test_knowsChainlinksCoordinators() public {
        (DeploymentBase.Deployment memory d, address owner) = _build(false);
        vm.chainId(1);
        vm.expectRevert("not Chainlink's coordinator");
        script.check(d, owner);
        coordinator = script.officialCoordinator(1);
        (d, owner) = _build(false);
        script.check(d, owner);
        assertEq(script.officialCoordinator(777), address(0));
    }

    /// Permissions can be given to any address, so the contracts' state cannot show them all. Their events do.
    function test_findsEveryPermissionThatWasGivenOut() public {
        vm.recordLogs();
        (DeploymentBase.Deployment memory d,) = _build(true);
        assertEq(script.extras(d, _entries(vm.getRecordedLogs())).length, 0);

        d.salesOracle.setReporter(evil, true);
        d.points.setRate(evil, 1e30);
        d.engine.appointSteward(address(d.weth), evil);
        d.engine.setGuardian(evil); // state, which `check` sees
        d.treasury.setProjectShare(address(d.weth), evil, 5_000);
        d.vault.setPlayersCollection(address(d.weth), true);
        d.vault.setPlayersShare(5_000);
        d.vault.setMaxOracleAge(1);
        vm.startPrank(d.timelock);
        TimelockController(payable(d.timelock)).grantRole(keccak256("PROPOSER_ROLE"), evil);
        TimelockController(payable(d.timelock)).grantRole(bytes32(0), multisig);
        vm.stopPrank();
        string[] memory found = script.extras(d, _entries(vm.getRecordedLogs()));
        assertEq(found.length, 9);
        assertEq(found[0], string.concat("sales oracle: reporter ", vm.toString(evil)));
        assertEq(found[1], string.concat("points: source ", vm.toString(evil)));
        assertEq(found[7], string.concat("timelock: a role for ", vm.toString(evil)));
        assertEq(found[8], string.concat("timelock: a role for ", vm.toString(multisig)));
    }

    function _entries(Vm.Log[] memory logs) internal pure returns (DeploymentBase.Entry[] memory entries) {
        entries = new DeploymentBase.Entry[](logs.length);
        for (uint256 i; i < logs.length; ++i) {
            entries[i] = DeploymentBase.Entry(logs[i].emitter, logs[i].topics);
        }
    }
}
