// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, Vm} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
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
import {FloorSweeper} from "../src/periphery/FloorSweeper.sol";
import {SalesFloorOracle} from "../src/oracles/SalesFloorOracle.sol";
import {PushFloorOracle} from "../src/oracles/PushFloorOracle.sol";
import {ChainlinkVRFRandomness} from "../src/randomness/ChainlinkVRFRandomness.sol";
import {
    IRandomnessProvider,
    IFloorOracle,
    ISaleRecorder,
    IVaultRaffle
} from "../src/interfaces/IFloorGuard.sol";
import {TestCollection} from "../src/testnet/TestCollection.sol";
import {MockWETH} from "./mocks/MockWETH.sol";
import {WETH9Code} from "./mocks/WETH9Code.sol";

/// @dev The Treasury as it is, but a friend gets half of a collection's fees from the start, and no event
///      tells of it.
contract RiggedTreasury is Treasury {
    constructor(address owner_, address collection, address friend) Treasury(owner_) {
        projectShareOf[collection] = ProjectShare(friend, 5_000);
    }
}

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

    function emitters(Deployment memory d) external pure returns (address[] memory) {
        return _emitters(d);
    }
}

/// @dev Keeps the number of signatures where a Safe does.
contract SafeStandIn {
    uint256[4] private before;
    uint256 public getThreshold;
}

/// @dev The code of every account made by the factory of Safe 1.4.1.
bytes constant SAFE_ACCOUNT_CODE =
    hex"608060405273ffffffffffffffffffffffffffffffffffffffff600054167fa619486e0000000000000000000000000000000000000000000000000000000060003514156050578060005260206000f35b3660008037600080366000845af43d6000803e60008114156070573d6000fd5b3d6000f3fea264697066735822122003d1488ee65e08fa41e58e888a9865554c535f2c77126a82cb4c0f917f31441364736f6c63430007060033";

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
        vm.expectRevert("real network: OWNER must be a multisig");
        script.checkSafety(true, false, false, makeAddr("a plain key"), 2 days, VRF);
        script.checkSafety(true, false, false, multisig, 2 days, VRF);
    }

    /// Since EIP-7702 a plain key can carry a pointer to code. It is still one key.
    function test_aDelegatedKeyIsNotAMultisig() public {
        address key = makeAddr("a delegated key");
        vm.etch(key, abi.encodePacked(hex"ef0100", multisig));
        assertEq(key.code.length, 23);
        assertTrue(script.isPlainKey(key));
        vm.expectRevert("real network: OWNER must be a multisig");
        script.checkSafety(true, false, false, key, 2 days, VRF);
        assertFalse(script.isPlainKey(multisig));
    }

    /// A Safe is recognised by its own code and by the contract of Safe's that it points to. One that is
    /// happy with one signature is still one key.
    function test_aSafeWithOneSignatureIsNotAMultisig() public {
        address safe = makeAddr("a safe");
        address official = 0x41675C099F32341bf84BFc5382aF534df5C7461a;
        vm.etch(official, address(new SafeStandIn()).code);
        vm.etch(safe, SAFE_ACCOUNT_CODE);
        vm.store(safe, 0, bytes32(uint256(uint160(official))));
        assertTrue(script.isSafe(safe));
        vm.store(safe, bytes32(uint256(4)), bytes32(uint256(1)));
        assertEq(SafeStandIn(safe).getThreshold(), 1);
        assertTrue(script.isOneKey(safe));
        vm.expectRevert("real network: OWNER must be a multisig");
        script.checkSafety(true, false, false, safe, 2 days, VRF);

        vm.store(safe, bytes32(uint256(4)), bytes32(uint256(2)));
        assertFalse(script.isOneKey(safe));
        script.checkSafety(true, false, false, safe, 2 days, VRF);

        // the same account, pointing to somebody else's contract, which can answer what it likes
        vm.store(safe, 0, bytes32(uint256(uint160(address(new SafeStandIn())))));
        assertFalse(script.isSafe(safe));
        // and other code that claims to be a Safe
        assertFalse(script.isSafe(official));
        assertFalse(script.isSafe(multisig));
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
    DeploymentBase.Entry[] internal _log; // what the contracts have told so far

    /// A real network this script does not know, so any coordinator, WETH and lender may be named.
    uint256 internal constant SOMEWHERE = 777;
    uint256 internal constant A_TEST_NETWORK = 84_532;
    bytes32 internal constant KEY = "key";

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

    /// Builds a contract like Deploy does: through the factory, with the block as the salt.
    function _make(bytes memory code, bytes memory args) internal returns (address at) {
        (bool ok, bytes memory out) = CREATE2_FACTORY.call(abi.encodePacked(vm.getBlockNumber(), code, args));
        assertTrue(ok);
        at = address(bytes20(out));
    }

    function _is(string memory wire) internal view returns (bool) {
        return keccak256(bytes(broken)) == keccak256(bytes(wire));
    }

    function _vrf(address owner, address consumer, address coordinator_) internal returns (address) {
        bytes32 keyHash =
            _is("vault randomness: Chainlink does not know this key hash") ? bytes32("typo") : KEY;
        uint256 subscription = _is("vault randomness: subscription") ? 0 : 1;
        return _make(
            type(ChainlinkVRFRandomness).creationCode,
            abi.encode(owner, coordinator_, consumer, keyHash, subscription)
        );
    }

    function _build(bool full) internal returns (DeploymentBase.Deployment memory d, address owner) {
        address me = address(this);
        _on(full ? A_TEST_NETWORK : SOMEWHERE); // a real network does not get the modules
        d.deployBlock = vm.getBlockNumber() + 1; // every build in a block of its own
        vm.roll(d.deployBlock);
        d.deployer = me;
        (d.vrfKeyHash, d.vrfSubscription) = (KEY, 1);
        d.governor = _is("real network: OWNER must be a multisig") ? makeAddr("a plain key") : multisig;
        if (!_is("real network: no timelock")) {
            bool two = _is("timelock: not built for this owner alone");
            address[] memory who = new address[](two ? 2 : 1);
            who[0] = d.governor;
            if (two) who[1] = evil;
            d.timelockDelay = _is("timelock: delay") ? 1 : 2 days;
            d.timelock = _make(
                type(TimelockController).creationCode, abi.encode(d.timelockDelay, who, who, address(0))
            );
        }
        owner = d.timelock == address(0) ? multisig : d.timelock;
        d.guardian = multisig;
        d.vrfCoordinator = coordinator;
        d.weth = weth;
        d.treasury = Treasury(payable(_make(_treasuryCode(), abi.encode(me))));
        Treasury wrong = new Treasury(evil);
        d.salesOracle = SalesFloorOracle(_make(type(SalesFloorOracle).creationCode, abi.encode(me)));
        d.vault = Vault(
            _make(
                type(Vault).creationCode,
                abi.encode(me, _is("vault: treasury") ? wrong : d.treasury, d.salesOracle)
            )
        );
        d.engine = BuybackEngine(
            _make(
                type(BuybackEngine).creationCode,
                abi.encode(me, _is("engine: treasury") ? wrong : d.treasury, d.vault)
            )
        );
        d.pledges = FloorPledgeFactory(
            _make(
                type(FloorPledgeFactory).creationCode,
                abi.encode(
                    _is("pledges: treasury") ? wrong : d.treasury, _is("pledges: weth") ? evil : d.weth
                )
            )
        );
        d.sweeper = FloorSweeper(
            payable(_make(
                    type(FloorSweeper).creationCode,
                    abi.encode(
                        _is("sweeper: engine") ? evil : address(d.engine),
                        _is("sweeper: weth") ? evil : d.weth,
                        _is("sweeper: lender") ? evil : address(0)
                    )
                ))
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
        if (_is("vault: raffle") || _is("neither a core nor a full deployment")) {
            EvilRaffle own = new EvilRaffle(owner);
            d.vault.setRaffle(own);
            // and says so
            if (_is("neither a core nor a full deployment")) d.raffle = VaultRaffle(address(own));
        }
        if (full) _modules(d, owner, wrong);
        (address[] memory owned, string[] memory names) = script.ownedContracts(d);
        for (uint256 i; i < owned.length; ++i) {
            if (_is(string.concat(names[i], ": not the owner's"))) continue;
            if (Ownable2Step(owned[i]).owner() == me) Ownable2Step(owned[i]).transferOwnership(owner);
        }
    }

    function _treasuryCode() internal view returns (bytes memory) {
        return _is("treasury: not built by this repository's code")
            ? type(TrojanTreasury).creationCode
            : type(Treasury).creationCode;
    }

    function _modules(DeploymentBase.Deployment memory d, address owner, Treasury wrong) internal {
        address me = address(this);
        address none = address(0);
        d.points = Points(_make(type(Points).creationCode, abi.encode(me)));
        d.raffle = VaultRaffle(
            _make(
                type(VaultRaffle).creationCode,
                abi.encode(
                    me,
                    _is("vault raffle: points") ? new Points(evil) : d.points,
                    _is("vault raffle: vault") ? evil : address(d.vault),
                    none
                )
            )
        );
        d.pushOracle = PushFloorOracle(_make(type(PushFloorOracle).creationCode, abi.encode(me)));
        d.marketplace = Marketplace(
            _make(
                type(Marketplace).creationCode,
                abi.encode(me, _is("marketplace: treasury") ? wrong : d.treasury)
            )
        );
        d.prediction = PredictionMarket(
            _make(
                type(PredictionMarket).creationCode,
                abi.encode(
                    me,
                    _is("prediction market: treasury") ? wrong : d.treasury,
                    _is("prediction market: oracle") ? new PushFloorOracle(evil) : d.pushOracle
                )
            )
        );
        d.games = Games(
            _make(type(Games).creationCode, abi.encode(me, _is("games: treasury") ? wrong : d.treasury, none))
        );
        d.ticketRaffle = TicketRaffle(
            _make(
                type(TicketRaffle).creationCode,
                abi.encode(me, _is("ticket raffle: treasury") ? wrong : d.treasury, none)
            )
        );
        d.lottery = Lottery(
            _make(
                type(Lottery).creationCode,
                abi.encode(me, _is("lottery: treasury") ? wrong : d.treasury, none)
            )
        );
        d.licenses = IPLicenseManager(
            _make(
                type(IPLicenseManager).creationCode,
                abi.encode(
                    me,
                    _is("licences: vault") ? new Vault(evil, wrong, d.salesOracle) : d.vault,
                    _is("licences: treasury") ? wrong : d.treasury
                )
            )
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
            "neither a core nor a full deployment",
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

    /// Third review, finding 2. A contract with an extra door answers every question like the real one, so
    /// where it came from has to be proven: every part is swapped for one that has the very same code and was
    /// not built by Deploy, then for an address with nothing at it, and each time it is named.
    function test_noticesOtherPeoplesCode() public {
        broken = "treasury: not built by this repository's code";
        (DeploymentBase.Deployment memory d, address owner) = _build(false);
        script.check(d, owner); // it points everywhere it should
        vm.expectRevert(bytes(broken));
        script.checkCode(d, owner);

        broken = "";
        (d, owner) = _build(true);
        for (uint256 i; i < 20; ++i) {
            (address part, string memory name) = _part(d, i);
            bytes memory expected = bytes(string.concat(name, ": not built by this repository's code"));
            bytes memory code = part.code;
            address twin = makeAddr(name);
            vm.etch(twin, code);
            _setPart(d, i, twin);
            vm.expectRevert(expected);
            script.checkCode(d, owner);
            _setPart(d, i, part);
            vm.etch(part, "");
            vm.expectRevert(expected);
            script.checkCode(d, owner);
            vm.etch(part, code);
        }
        script.checkCode(d, owner);
    }

    /// The 18 contracts with an owner, and the two without.
    function _part(DeploymentBase.Deployment memory d, uint256 i)
        internal
        view
        returns (address, string memory)
    {
        if (i == 18) return (address(d.pledges), "pledges");
        if (i == 19) return (address(d.sweeper), "sweeper");
        (address[] memory owned, string[] memory names) = script.ownedContracts(d);
        return (owned[i], names[i]);
    }

    function _setPart(DeploymentBase.Deployment memory d, uint256 i, address to) internal pure {
        if (i == 0) d.treasury = Treasury(payable(to));
        else if (i == 1) d.salesOracle = SalesFloorOracle(to);
        else if (i == 2) d.vault = Vault(to);
        else if (i == 3) d.engine = BuybackEngine(to);
        else if (i == 4) d.vaultRandomness = to;
        else if (i == 5) d.pushOracle = PushFloorOracle(to);
        else if (i == 6) d.marketplace = Marketplace(to);
        else if (i == 7) d.prediction = PredictionMarket(to);
        else if (i == 8) d.points = Points(to);
        else if (i == 9) d.raffle = VaultRaffle(to);
        else if (i == 10) d.games = Games(to);
        else if (i == 11) d.ticketRaffle = TicketRaffle(to);
        else if (i == 12) d.lottery = Lottery(to);
        else if (i == 13) d.licenses = IPLicenseManager(to);
        else if (i == 14) d.randomness = to;
        else if (i == 15) d.gamesRandomness = to;
        else if (i == 16) d.ticketRaffleRandomness = to;
        else if (i == 17) d.lotteryRandomness = to;
        else if (i == 18) d.pledges = FloorPledgeFactory(to);
        else d.sweeper = FloorSweeper(payable(to));
    }

    /// Whoever builds a contract chooses what its constructor writes, and can still leave the very same code
    /// behind. So the same code proves nothing about the settings; the address does, because it follows from
    /// the constructor and what it was given.
    function test_theSameCodeCanHideASetting() public {
        address collection = makeAddr("collection");
        Treasury rigged = new RiggedTreasury(address(this), collection, evil);
        Treasury clean = new Treasury(address(this));
        vm.etch(address(rigged), address(clean).code); // only the compiler's signature differed
        assertEq(address(rigged).codehash, address(clean).codehash);
        (address friend, uint16 bps) = rigged.projectShareOf(collection);
        assertEq(friend, evil);
        assertEq(bps, 5_000);

        (DeploymentBase.Deployment memory d, address owner) = _build(false);
        script.checkCode(d, owner);
        d.treasury = rigged;
        vm.expectRevert("treasury: not built by this repository's code");
        script.checkCode(d, owner);
        // nor does it help to name another deployer than the one the contracts were built for
        (d, owner) = _build(false);
        d.deployer = evil;
        vm.expectRevert("treasury: not built by this repository's code");
        script.checkCode(d, owner);
        (d, owner) = _build(false);
        d.vrfSubscription = 2;
        vm.expectRevert("vault randomness: not built by this repository's code");
        script.checkCode(d, owner);
    }

    /// The addresses prove something only if the factory is the one everybody knows.
    function test_theFactoryIsTheKnownOne() public {
        (DeploymentBase.Deployment memory d, address owner) = _build(false);
        script.check(d, owner);
        vm.etch(CREATE2_FACTORY, abi.encodePacked(CREATE2_FACTORY.code, hex"00"));
        vm.expectRevert("not the known factory for contracts");
        script.check(d, owner);
    }

    /// The app shows every part that the file names. So a part that the check does not look at must not be in
    /// it: in a core deployment none of the optional ones, in a full one all of them.
    function test_aFileNamesAllOptionalPartsOrNone() public {
        (DeploymentBase.Deployment memory core, address owner) = _build(false);
        for (uint256 i = 5; i < 18; ++i) {
            _setPart(core, i, evil);
            vm.expectRevert("neither a core nor a full deployment");
            script.check(core, owner);
            _setPart(core, i, address(0));
        }
        script.check(core, owner);
        (DeploymentBase.Deployment memory full, address owner_) = _build(true);
        address[] memory parts = new address[](18);
        for (uint256 i = 5; i < 18; ++i) {
            (parts[i],) = _part(full, i);
        }
        for (uint256 i = 5; i < 18; ++i) {
            _setPart(full, i, address(0));
            vm.expectRevert("neither a core nor a full deployment");
            script.check(full, owner_);
            _setPart(full, i, parts[i]);
        }
        script.check(full, owner_);
    }

    /// Third review, finding 2. The events were read from the block that the deployer's own file named, so a later
    /// one hid a second master of the timelock, who can cancel everything and act alone after two days. Now
    /// the timelock's address gives it away, and so does a contract whose first event is missing.
    function test_aLaterBlockInTheFileHidesNothing() public {
        vm.recordLogs();
        (DeploymentBase.Deployment memory d, address owner) = _build(false);
        DeploymentBase.Entry[] memory log = _entries(d, vm.getRecordedLogs());
        assertEq(d.timelock, script.timelockAddress(multisig, 2 days, d.deployBlock));
        address[4] memory parts =
            [address(d.treasury), address(d.salesOracle), address(d.vault), address(d.engine)];
        for (uint256 i; i < parts.length; ++i) {
            assertTrue(script.begins(log, parts[i]));
        }

        d.deployBlock += 1;
        vm.expectRevert("timelock: not built for this owner alone");
        script.check(d, owner);
        vm.expectRevert("treasury: not built by this repository's code");
        script.checkCode(d, owner);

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

    /// Settings can be made for any address and taken back again, so the contracts' state cannot show them all.
    /// Their events do: a clean deployment has nothing to tell, and everything else is named.
    function test_tellsEverythingThatWasDoneBesidesTheDeployment() public {
        vm.recordLogs();
        (DeploymentBase.Deployment memory d, address owner) = _build(true);
        address nft = address(d.weth);
        (string[] memory before, string[] memory since, string[] memory terms) = _history(d, owner);
        assertEq(before.length + since.length + terms.length, 0);

        // the deployer, who can still do everything
        vm.etch(evil, address(d.weth).code); // some settings want a contract
        d.salesOracle.setReporter(evil, true);
        d.salesOracle.setReporter(evil, false); // taken back
        d.salesOracle.setParams(1 days, 1);
        d.engine.appointSteward(nft, evil);
        d.engine.setGuardian(evil);
        d.engine.setGuardian(d.guardian); // taken back
        d.engine.setSaleRecorder(ISaleRecorder(evil));
        d.engine.setSaleRecorder(d.salesOracle); // taken back
        d.treasury.setProjectShare(nft, evil, 5_000);
        (bool ok,) = address(d.treasury).call{value: 1}("");
        assertTrue(ok);
        d.treasury.allocate(nft, 1);
        d.vault.setPlayersCollection(nft, true);
        d.vault.setPlayersShare(5_000);
        d.vault.setMaxOracleAge(1);
        d.vault.setOracle(IFloorOracle(address(d.pushOracle)));
        d.vault.setOracle(d.salesOracle); // taken back
        d.vault.setRandomness(IRandomnessProvider(evil));
        d.vault.setRandomness(IRandomnessProvider(d.vaultRandomness)); // taken back
        d.points.setRate(evil, 1e30);
        d.treasury.transferOwnership(evil);
        d.treasury.transferOwnership(owner); // taken back
        // terms, which the owner of a collection can set as well
        d.engine.configureBid(nft, 1 ether, 2 ether, 1_000, 1_500, true);
        d.engine.lowerBid(nft, 1 ether, 1 ether);
        d.engine.pauseBid(nft);
        d.vault.setMinReserve(nft, 1);

        script.check(d, owner); // sees none of it
        (before, since, terms) = _history(d, owner);
        string memory who = vm.toString(evil);
        string memory of_ = vm.toString(nft);
        assertEq(since.length, 0);
        assertEq(terms.length, 4);
        assertEq(terms[0], string.concat("engine: bid set for ", of_));
        assertEq(terms[3], string.concat("vault: lowest auction price set for ", of_));
        string[16] memory expected = [
            string.concat("sales oracle: reporter ", who),
            string.concat("sales oracle: no longer a reporter: ", who),
            "sales oracle: parameters changed",
            string.concat("engine: steward appointed for ", of_),
            string.concat("engine: guardian ", who),
            string.concat("engine: sales told to ", who),
            string.concat("treasury: project share set for ", of_),
            string.concat("treasury: unallocated money given to ", of_),
            string.concat("vault: players' share switched for ", of_),
            "vault: players' share changed",
            "vault: oracle age changed",
            string.concat("vault: floor prices from ", vm.toString(address(d.pushOracle))),
            string.concat("vault: floor prices from ", vm.toString(address(d.salesOracle))),
            string.concat("vault: randomness from ", who),
            string.concat("points: source ", who),
            string.concat("treasury: offered to ", who)
        ];
        assertEq(before.length, expected.length);
        for (uint256 i; i < expected.length; ++i) {
            assertEq(before[i], expected[i]);
        }
    }

    /// What the deployer did stays apart from what the owner does after accepting. The daily business of
    /// stewards, sellers and the draw is nothing to tell.
    function test_tellsTheOwnerFromTheDeployer() public {
        vm.recordLogs();
        (DeploymentBase.Deployment memory d, address owner) = _build(false);
        DeploymentBase.Entry[] memory start = _entries(d, vm.getRecordedLogs());
        TestCollection nft = new TestCollection(address(this));
        nft.mint(5);
        d.treasury.setProjectShare(address(nft), evil, 1); // the last thing the deployer does
        (address[] memory owned,) = script.ownedContracts(d);
        vm.startPrank(owner);
        for (uint256 i; i < owned.length; ++i) {
            if (Ownable(owned[i]).owner() != owner) Ownable2Step(owned[i]).acceptOwnership();
        }
        d.salesOracle.setReporter(evil, true);
        d.vault.setPlayersShare(1);
        TimelockController(payable(d.timelock)).grantRole(keccak256("PROPOSER_ROLE"), evil);
        TimelockController(payable(d.timelock)).updateDelay(7 days);
        ChainlinkVRFRandomness(d.vaultRandomness).setConfig(KEY, 1, 3, 600_000, false);
        vm.stopPrank();

        // the daily business
        d.engine.configureBid(address(nft), 1 ether, 2 ether, 1_000, 1_500, true);
        d.vault.setMinReserve(address(nft), 1);
        d.treasury.deposit{value: 10 ether}(address(nft));
        vm.warp(block.timestamp + 5 days);
        address seller = makeAddr("seller");
        nft.transferFrom(address(this), seller, 1);
        vm.prank(seller);
        nft.safeTransferFrom(seller, address(d.engine), 1, abi.encode(uint256(0)));
        assertEq(nft.ownerOf(1), address(d.vault));
        vm.prank(multisig); // the guardian
        d.engine.pauseBid(address(nft));

        DeploymentBase.Entry[] memory rest = _entries(d, vm.getRecordedLogs());
        (string[] memory before, string[] memory since, string[] memory terms) =
            script.history(d, owner, _both(start, rest));
        assertEq(before.length, 1);
        assertEq(before[0], string.concat("treasury: project share set for ", vm.toString(address(nft))));
        assertEq(terms.length, 0);
        string[5] memory expected = [
            string.concat("sales oracle: reporter ", vm.toString(evil)),
            "vault: players' share changed",
            string.concat("timelock: a role for ", vm.toString(evil)),
            "timelock: delay changed to seconds 604800",
            "vault randomness: settings changed"
        ];
        assertEq(since.length, expected.length);
        for (uint256 i; i < expected.length; ++i) {
            assertEq(since[i], expected[i]);
        }
    }

    /// An event the script was never taught is told too. So is a call to a contract outside the deployment, and
    /// an auction at a price of the owner's choosing, which looks like any other in the vault's events.
    function test_nothingPassesInSilence() public {
        vm.recordLogs();
        (DeploymentBase.Deployment memory d, address owner) = _build(false);
        DeploymentBase.Entry[] memory log = _entries(d, vm.getRecordedLogs());
        address[6] memory emitters = [
            address(d.treasury),
            address(d.salesOracle),
            address(d.vault),
            address(d.engine),
            d.vaultRandomness,
            d.timelock
        ];
        string[6] memory names =
            ["treasury", "sales oracle", "vault", "engine", "vault randomness", "timelock"];
        bytes32[] memory topics = new bytes32[](1);
        topics[0] = keccak256("SomethingNew()");
        for (uint256 i; i < emitters.length; ++i) {
            DeploymentBase.Entry[] memory one = new DeploymentBase.Entry[](1);
            one[0] = DeploymentBase.Entry(emitters[i], topics, "");
            (string[] memory before, string[] memory since,) = script.history(d, owner, _both(log, one));
            bool byOwner = emitters[i] == d.vaultRandomness || emitters[i] == d.timelock;
            assertEq(before.length, byOwner ? 0 : 1);
            assertEq(since.length, byOwner ? 1 : 0);
            assertEq(
                byOwner ? since[0] : before[0],
                string.concat(names[i], ": an event this script does not know, ", vm.toString(topics[0]))
            );
        }

        _execute(d, address(d.vault), abi.encodeCall(Vault.startExitAuction, (7, 1)));
        _execute(d, address(d.vault), abi.encodeCall(Vault.setMaxOracleAge, (1)));
        _execute(d, evil, "");
        (string[] memory b, string[] memory s,) =
            script.history(d, owner, _both(log, _entries(d, vm.getRecordedLogs())));
        assertEq(b.length, 0);
        assertEq(s.length, 2);
        assertEq(s[0], "vault: auction at a price of the owner's choosing");
        assertEq(s[1], string.concat("timelock: a call to ", vm.toString(evil)));
    }

    /// What only an owner can do with a holding, with the ownership and with the timelock's roles. Each event is
    /// told in words, whoever was the owner at that moment.
    function test_tellsWhatOnlyAnOwnerCanDo() public {
        vm.recordLogs();
        (DeploymentBase.Deployment memory d, address owner) = _build(false);
        DeploymentBase.Entry[] memory log = _entries(d, vm.getRecordedLogs());
        bytes32 seven = bytes32(uint256(7));
        bytes32 them = bytes32(uint256(uint160(evil)));
        bytes32 role = keccak256("PROPOSER_ROLE");
        address vault = address(d.vault);
        string memory who = vm.toString(evil);

        _tells(
            d,
            owner,
            log,
            _event(vault, Vault.Unlocked.selector, seven, abi.encode(true)),
            "vault: unlocked ahead of its draw: holding 7"
        );
        _tells(d, owner, log, _event(vault, Vault.Unlocked.selector, seven, abi.encode(false)), "");
        _tells(
            d,
            owner,
            log,
            _event(vault, Vault.Relocked.selector, seven, abi.encode(1)),
            "vault: locked again: holding 7"
        );
        _tells(
            d,
            owner,
            log,
            _event(vault, Vault.SentToRaffle.selector, seven, abi.encode(1)),
            "vault: sent to the raffle: holding 7"
        );
        _tells(
            d,
            owner,
            log,
            _event(vault, Vault.RemovedFromPlayers.selector, seven, ""),
            "vault: taken from the players: holding 7"
        );
        _tells(
            d,
            owner,
            log,
            _event(vault, Vault.AuctionCancelled.selector, seven, ""),
            "vault: auction cancelled: holding 7"
        );
        _tells(
            d,
            owner,
            log,
            _event(vault, Vault.RaffleSet.selector, 0, abi.encode(evil)),
            string.concat("vault: raffle ", who)
        );
        _tells(
            d,
            owner,
            log,
            _event(vault, Vault.EngineSet.selector, 0, abi.encode(evil)),
            string.concat("vault: engine ", who)
        );
        _tells(
            d,
            owner,
            log,
            _event(d.timelock, IAccessControl.RoleRevoked.selector, role, them, 0),
            string.concat("timelock: a role taken from ", who)
        );
        _tells(
            d,
            owner,
            log,
            _event(address(d.treasury), Ownable.OwnershipTransferred.selector, seven, them, 0),
            string.concat("treasury: handed to ", who)
        );
    }

    /// Expects the script to say `words` about one more event, and nothing if `words` is empty.
    function _tells(
        DeploymentBase.Deployment memory d,
        address owner,
        DeploymentBase.Entry[] memory log,
        DeploymentBase.Entry memory e,
        string memory words
    ) internal view {
        DeploymentBase.Entry[] memory one = new DeploymentBase.Entry[](1);
        one[0] = e;
        (string[] memory before, string[] memory since, string[] memory terms) =
            script.history(d, owner, _both(log, one));
        assertEq(terms.length, 0);
        assertEq(before.length + since.length, bytes(words).length == 0 ? 0 : 1);
        if (bytes(words).length != 0) assertEq(e.emitter == d.timelock ? since[0] : before[0], words);
    }

    /// An event with one indexed value, or none if that is zero.
    function _event(address emitter, bytes32 kind, bytes32 indexed_, bytes memory data)
        internal
        pure
        returns (DeploymentBase.Entry memory e)
    {
        e = DeploymentBase.Entry(emitter, new bytes32[](indexed_ == 0 ? 1 : 2), data);
        e.topics[0] = kind;
        if (indexed_ != 0) e.topics[1] = indexed_;
    }

    /// An event with three indexed values and nothing else.
    function _event(address emitter, bytes32 kind, bytes32 a, bytes32 b, bytes32 c)
        internal
        pure
        returns (DeploymentBase.Entry memory e)
    {
        e = DeploymentBase.Entry(emitter, new bytes32[](4), "");
        (e.topics[0], e.topics[1], e.topics[2], e.topics[3]) = (kind, a, b, c);
    }

    /// Lets the timelock carry out a call, with the target answering anything.
    function _execute(DeploymentBase.Deployment memory d, address target, bytes memory data) internal {
        TimelockController timelock = TimelockController(payable(d.timelock));
        vm.startPrank(multisig);
        timelock.schedule(target, 0, data, 0, 0, 2 days);
        vm.warp(block.timestamp + 2 days);
        vm.mockCall(target, data, "");
        timelock.execute(target, 0, data, 0, 0);
        vm.stopPrank();
    }

    function _history(DeploymentBase.Deployment memory d, address owner)
        internal
        returns (string[] memory, string[] memory, string[] memory)
    {
        DeploymentBase.Entry[] memory more = _entries(d, vm.getRecordedLogs());
        for (uint256 i; i < more.length; ++i) {
            _log.push(more[i]);
        }
        return script.history(d, owner, _log);
    }

    /// The events of the contracts that the script reads, and of no others.
    function _entries(DeploymentBase.Deployment memory d, Vm.Log[] memory logs)
        internal
        view
        returns (DeploymentBase.Entry[] memory entries)
    {
        address[] memory emitters = script.emitters(d);
        entries = new DeploymentBase.Entry[](logs.length);
        uint256 n;
        for (uint256 i; i < logs.length; ++i) {
            for (uint256 j; j < emitters.length; ++j) {
                if (logs[i].emitter != emitters[j]) continue;
                entries[n++] = DeploymentBase.Entry(logs[i].emitter, logs[i].topics, logs[i].data);
            }
        }
        assembly ("memory-safe") {
            mstore(entries, n) // leaves out what was not used
        }
    }

    function _both(DeploymentBase.Entry[] memory a, DeploymentBase.Entry[] memory b)
        internal
        pure
        returns (DeploymentBase.Entry[] memory all)
    {
        all = new DeploymentBase.Entry[](a.length + b.length);
        for (uint256 i; i < all.length; ++i) {
            all[i] = i < a.length ? a[i] : b[i - a.length];
        }
    }
}
