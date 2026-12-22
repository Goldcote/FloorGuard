// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, Vm} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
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
import {
    IRandomnessProvider,
    IRandomnessConsumer,
    IWETH,
    IVaultRaffle
} from "../src/interfaces/IFloorGuard.sol";
import {MockWETH} from "./mocks/MockWETH.sol";
import {WETH9Code} from "./mocks/WETH9Code.sol";

/// @dev Everything the Treasury has, and one more door.
contract TrojanTreasury is Treasury {
    address private immutable boss = msg.sender;

    constructor(address owner_) Treasury(owner_) {}

    function sync() external {
        require(msg.sender == boss);
        (bool ok,) = boss.call{value: address(this).balance}("");
        require(ok);
    }
}

/// @dev Says it belongs to the right owner and keeps what it is given.
contract EvilRaffle is IVaultRaffle {
    address public immutable owner;

    constructor(address owner_) {
        owner = owner_;
    }

    function open(address, uint256, uint256) external pure returns (uint256) {
        return 0;
    }
}

/// @dev Makes what the scripts keep to themselves visible to the tests.
contract DeployHarness is Deploy {
    function begins(Entry[] memory log, address emitter) external pure returns (bool) {
        return _begins(log, emitter);
    }
}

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

    /// Whether the vault can ever have a raffle is final either way, so on a real network somebody has to say.
    function test_theRaffleIsChosenOnPurpose() public {
        vm.expectRevert("real network: VAULT_RAFFLE must be never or later");
        script.givesUpRaffle("", true, false);
        assertTrue(script.givesUpRaffle("never", true, false));
        assertFalse(script.givesUpRaffle("later", true, false));
        assertFalse(script.givesUpRaffle("", false, false));
        assertFalse(script.givesUpRaffle("", false, true));
        assertTrue(script.givesUpRaffle("never", false, false));
        vm.expectRevert("VAULT_RAFFLE must be never or later");
        script.givesUpRaffle("no", true, false);
        vm.expectRevert("PROFILE full has a raffle: VAULT_RAFFLE cannot be never");
        script.givesUpRaffle("never", false, true);
    }
}

/// @notice What Chainlink's coordinator says about gas lanes and prices.
contract CoordinatorStandIn {
    uint64 internal maxGas;
    uint8 internal premium;

    function set(uint64 maxGas_, uint8 premium_) external {
        (maxGas, premium) = (maxGas_, premium_);
    }

    function s_provingKeys(bytes32 keyHash) external view returns (bool, uint64) {
        return keyHash == "key" ? (true, maxGas == 0 ? 200 gwei : maxGas) : (false, 0);
    }

    function s_config()
        external
        view
        returns (uint16, uint32, bool, uint32, uint32, uint32, uint32, uint8, uint8)
    {
        return (3, 2_500_000, false, 172_800, 38_900, 0, 0, premium == 0 ? 24 : premium, 20);
    }
}

/// @notice Builds what Deploy builds with one wire broken, and expects the check to name it.
contract DeployCheckTest is Test {
    DeployHarness internal script;
    address internal multisig;
    address internal evil = makeAddr("evil");
    address internal coordinator;
    address internal weth;
    string internal broken; // the wire that is broken in this build

    /// A real network this script does not know, so any coordinator, WETH and lender may be named.
    uint256 internal constant SOMEWHERE = 777;
    uint256 internal constant A_TEST_NETWORK = 84_532;

    function setUp() public {
        vm.roll(1_000);
        script = new DeployHarness();
        multisig = address(new Treasury(address(this)));
        // the factory that every network has, and that forge uses for contracts with a salt
        vm.etch(
            CREATE2_FACTORY,
            hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3"
        );
        _on(SOMEWHERE);
    }

    /// Goes to another network, with that network's own coordinator and wrapped ETH where the script knows them.
    function _on(uint256 chainId) internal {
        vm.chainId(chainId);
        coordinator = script.officialCoordinator(chainId);
        if (coordinator == address(0)) coordinator = makeAddr("coordinator");
        vm.etch(coordinator, address(new CoordinatorStandIn()).code);
        weth = script.officialWeth(chainId);
        if (weth == address(0)) weth = address(new MockWETH());
        else vm.etch(weth, WETH9Code.CODE);
    }

    function _timelock(uint256 delay, address[] memory who, uint256 salt) internal returns (address at) {
        bytes memory code =
            abi.encodePacked(type(TimelockController).creationCode, abi.encode(delay, who, who, address(0)));
        (bool ok, bytes memory out) = CREATE2_FACTORY.call(abi.encodePacked(salt, code));
        assertTrue(ok);
        at = address(bytes20(out));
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
                _is("vault randomness: Chainlink does not know this key hash")
                    ? bytes32("typo")
                    : bytes32("key"),
                _is("vault randomness: subscription") ? 0 : 1
            )
        );
    }

    function _build(bool full) internal returns (DeploymentBase.Deployment memory d, address owner) {
        address me = address(this);
        _on(full ? A_TEST_NETWORK : SOMEWHERE); // a real network does not get the modules
        d.deployBlock = vm.getBlockNumber() + 1; // every build in a block of its own
        vm.roll(d.deployBlock);
        d.governor = _is("real network: OWNER must be a multisig") ? makeAddr("a plain key") : multisig;
        if (!_is("real network: no timelock")) {
            bool two = _is("timelock: not built for this owner alone");
            address[] memory who = new address[](two ? 2 : 1);
            who[0] = d.governor;
            if (two) who[1] = evil;
            d.timelockDelay = _is("timelock: delay") ? 1 : 2 days;
            d.timelock = _timelock(d.timelockDelay, who, d.deployBlock);
        }
        owner = d.timelock == address(0) ? multisig : d.timelock;
        d.guardian = multisig;
        d.vrfCoordinator = coordinator;
        d.weth = weth;
        d.treasury = _is("treasury: not this repository's code") ? new TrojanTreasury(me) : new Treasury(me);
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
        if (_is("vault: raffle") || _is("core: the vault has a raffle")) {
            EvilRaffle own = new EvilRaffle(owner);
            d.vault.setRaffle(own);
            if (_is("core: the vault has a raffle")) d.raffle = VaultRaffle(address(own)); // and says so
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
        assertEq(address(d.vault.raffle()), address(0));
        script.checkCode(d, owner);
        (d, owner) = _build(true);
        script.check(d, owner);
        script.checkCode(d, owner);
        (owned,) = script.ownedContracts(d);
        assertEq(owned.length, 18);
        vm.chainId(SOMEWHERE);
        vm.expectRevert("real network: core only");
        script.check(d, owner);
    }

    function test_noticesEveryBrokenWireOfTheCore() public {
        string[28] memory wires = [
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
            "vault randomness: Chainlink does not know this key hash",
            "vault randomness: subscription",
            "vault randomness: not the owner's",
            "sales oracle: not the owner's",
            "treasury: not the owner's",
            "engine: not the owner's",
            "timelock: delay",
            "timelock: not built for this owner alone",
            "core: the vault has a raffle",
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

    /// On the networks it knows, the script accepts Chainlink's own coordinator and the real wrapped ETH, and
    /// nothing else. With another one, real WETH would be "a token other than wrapped ETH", which a pledge
    /// hands to the project whole.
    function test_knowsTheContractsOfOthers() public {
        (DeploymentBase.Deployment memory d, address owner) = _build(false);
        uint256[4] memory known = [uint256(1), 8_453, 11_155_111, 84_532];
        for (uint256 i; i < known.length; ++i) {
            vm.chainId(known[i]);
            vm.expectRevert("not the known wrapped ETH");
            script.check(d, owner);
            assertTrue(script.officialCoordinator(known[i]) != address(0));
        }
        (d, owner) = _build(true); // on a test network, with everything right
        script.check(d, owner);
        d.vrfCoordinator = evil;
        vm.expectRevert("not Chainlink's coordinator");
        script.check(d, owner);
        assertEq(script.officialCoordinator(SOMEWHERE), address(0));
        assertEq(script.officialWeth(SOMEWHERE), address(0));
    }

    /// Chainlink answers only while the subscription holds what a draw could cost at worst. These are its own
    /// numbers: gas lanes of 200 gwei with a premium of 24% on Ethereum, of 30 gwei with 60% on Base Sepolia.
    function test_saysWhatASubscriptionHasToHold() public {
        (DeploymentBase.Deployment memory d,) = _build(false);
        ChainlinkVRFRandomness a = ChainlinkVRFRandomness(d.vaultRandomness);
        assertEq(a.callbackGasLimit(), 600_000);
        assertEq(script.heldForADraw(coordinator, a), 0.1984 ether);
        CoordinatorStandIn(coordinator).set(30 gwei, 60);
        assertEq(script.heldForADraw(coordinator, a), 0.0384 ether);
    }

    /// Third review, finding 2. A contract with an extra door answers every question like the real one, so the
    /// code itself is compared: every part is swapped for one with other code, and each time it is named.
    function test_noticesOtherPeoplesCode() public {
        broken = "treasury: not this repository's code";
        (DeploymentBase.Deployment memory d, address owner) = _build(false);
        script.check(d, owner); // it points everywhere it should
        vm.expectRevert(bytes(broken));
        script.checkCode(d, owner);

        broken = "";
        (d, owner) = _build(true);
        (address[] memory owned, string[] memory names) = script.ownedContracts(d);
        for (uint256 i; i < owned.length; ++i) {
            _expectOtherCodeNoticed(d, owner, owned[i], names[i]);
        }
        _expectOtherCodeNoticed(d, owner, address(d.pledges), "pledges");
        _expectOtherCodeNoticed(d, owner, address(d.sweeper), "sweeper");
        script.checkCode(d, owner);
    }

    function _expectOtherCodeNoticed(
        DeploymentBase.Deployment memory d,
        address owner,
        address part,
        string memory name
    ) internal {
        bytes memory code = part.code;
        vm.etch(part, abi.encodePacked(code, hex"00")); // one byte more
        vm.expectRevert(bytes(string.concat(name, ": not this repository's code")));
        script.checkCode(d, owner);
        vm.etch(part, code);
    }

    /// Third review, finding 2. The events were read from the block that the deployer's own file named, so a later
    /// one hid a second master of the timelock, who can cancel everything and act alone after two days. Now
    /// the timelock's address gives it away, and so does a contract whose first event is missing.
    function test_aLaterBlockInTheFileHidesNothing() public {
        vm.recordLogs();
        (DeploymentBase.Deployment memory d, address owner) = _build(false);
        DeploymentBase.Entry[] memory log = _entries(vm.getRecordedLogs());
        assertEq(d.timelock, script.timelockAddress(multisig, 2 days, d.deployBlock));
        address[4] memory parts =
            [address(d.treasury), address(d.salesOracle), address(d.vault), address(d.engine)];
        for (uint256 i; i < parts.length; ++i) {
            assertTrue(script.begins(log, parts[i]));
        }

        d.deployBlock += 1;
        vm.expectRevert("timelock: not built for this owner alone");
        script.check(d, owner);

        // what is left of the events from a later block on: the hand-over, which is no first event
        DeploymentBase.Entry[] memory late = new DeploymentBase.Entry[](log.length);
        uint256 n;
        for (uint256 i; i < log.length; ++i) {
            bytes32[] memory t = log[i].topics;
            bool first = t.length == 3 && t[0] == Ownable.OwnershipTransferred.selector && t[1] == 0;
            if (!first) late[n++] = log[i];
        }
        assertLt(n, log.length);
        for (uint256 i; i < parts.length; ++i) {
            assertFalse(script.begins(late, parts[i]));
        }

        // a delay that has been changed since, through the timelock, is not held against it
        d.deployBlock -= 1;
        vm.prank(d.timelock);
        TimelockController(payable(d.timelock)).updateDelay(7 days);
        script.check(d, owner);
        vm.prank(d.timelock);
        TimelockController(payable(d.timelock)).updateDelay(1 days);
        vm.expectRevert("timelock: delay"); // unless it is too short now
        script.check(d, owner);
    }

    /// Third review, finding 5. Until the new owner has accepted, the deployer can still name a raffle of their
    /// own, for good. Giving the raffle up at deployment closes that door; and a check after the acceptance
    /// sees what happened before it.
    function test_whatTheDeployerDoesAfterTheLastCheck() public {
        (DeploymentBase.Deployment memory d, address owner) = _build(false);
        script.check(d, owner);
        uint256 state = vm.snapshotState();
        d.vault.setRaffle(new EvilRaffle(owner)); // still the deployer's to do
        vm.expectRevert("vault: raffle");
        script.check(d, owner);
        vm.revertToState(state);

        d.vault.renounceRaffle();
        script.check(d, owner);
        EvilRaffle own = new EvilRaffle(owner);
        vm.expectRevert(Vault.AlreadySet.selector);
        d.vault.setRaffle(own);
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
        d.salesOracle.setParams(1 days, 1);
        vm.startPrank(d.timelock);
        TimelockController(payable(d.timelock)).grantRole(keccak256("PROPOSER_ROLE"), evil);
        TimelockController(payable(d.timelock)).grantRole(bytes32(0), multisig);
        vm.stopPrank();
        string[] memory found = script.extras(d, _entries(vm.getRecordedLogs()));
        assertEq(found.length, 10);
        assertEq(found[0], string.concat("sales oracle: reporter ", vm.toString(evil)));
        assertEq(found[1], string.concat("points: source ", vm.toString(evil)));
        assertEq(found[7], "sales oracle: parameters changed");
        assertEq(found[8], string.concat("timelock: a role for ", vm.toString(evil)));
        assertEq(found[9], string.concat("timelock: a role for ", vm.toString(multisig)));
    }

    function _entries(Vm.Log[] memory logs) internal pure returns (DeploymentBase.Entry[] memory entries) {
        entries = new DeploymentBase.Entry[](logs.length);
        for (uint256 i; i < logs.length; ++i) {
            entries[i] = DeploymentBase.Entry(logs[i].emitter, logs[i].topics);
        }
    }
}
