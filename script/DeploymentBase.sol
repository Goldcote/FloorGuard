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
import {FloorSweeper} from "../src/periphery/FloorSweeper.sol";
import {SalesFloorOracle} from "../src/oracles/SalesFloorOracle.sol";
import {PushFloorOracle} from "../src/oracles/PushFloorOracle.sol";
import {ChainlinkVRFRandomness} from "../src/randomness/ChainlinkVRFRandomness.sol";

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

/// @dev The part of a Safe that tells who can act for it.
interface ISafe {
    function VERSION() external view returns (string memory);
    function getOwners() external view returns (address[] memory);
    function getThreshold() external view returns (uint256);
    function getModulesPaginated(address start, uint256 pageSize)
        external
        view
        returns (address[] memory modules, address next);
}

/// @notice What a deployment consists of, how it is written to `deployments/<chainId>.json` and read back,
///         and the checks that every part is what it claims to be and points where it should. Deploy,
///         AcceptOwnership and CheckDeployment all use the same ones.
///
///         The file comes from whoever deployed, so nothing in it is taken on trust:
///         - Every contract's address follows from this repository's code, the arguments it was built with and
///           the block, so an address that fits proves how the contract began, settings included.
///         - From there on, every setting leaves an event. All events are read, from the first one on, and
///           whatever a clean deployment does not leave behind is named, what this script does not know
///           included.
///         - What the contracts point to now is read from the contracts.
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
    /// @dev The code of the factory at `CREATE2_FACTORY`, which builds a contract at an address that follows
    ///      from its code. The same on every network that has it (github.com/Arachnid/deterministic-deployment-proxy).
    bytes32 internal constant FACTORY_CODE =
        0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989;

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
        bytes32 vrfKeyHash; // what the randomness was built with, as the next one
        uint256 vrfSubscription;
        address deployer; // owned the contracts until the owner accepted them
        uint256 deployBlock;
    }

    /// @dev One event of a deployed contract.
    struct Entry {
        address emitter;
        bytes32[] topics;
        bytes data;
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

    /// @notice Whether one key is enough to act for `account`, as far as this script can tell. A Safe that
    ///         wants one signature is one key with more steps.
    function isOneKey(address account) public view returns (bool) {
        return isPlainKey(account) || (isSafe(account) && ISafe(account).getThreshold() < 2);
    }

    /// @notice Whether `account` is a Safe, version 1.3.0, 1.4.1 or 1.5.0: has the code of a Safe's account and
    ///         points to one of Safe's own contracts (github.com/safe-global/safe-deployments). Anything else
    ///         could answer questions about its signers as it likes.
    function isSafe(address account) public view returns (bool) {
        bytes32 code = account.codehash;
        if (
            code != 0xb89c1b3bdf2cf8827818646bce9a8f6e372885f8c55e5c07acbd307cb133b000
                && code != 0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c
                && code != 0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f
        ) return false;
        address[8] memory official = [
            0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552, // 1.3.0
            0x69f4D1788e39c87893C980c06EdF4b7f686e2938,
            0x3E5c63644E683549055b9Be8653de26E0B4CD36E,
            0xfb1bffC9d739B8D520DaF37dF666da4C687191EA,
            0x41675C099F32341bf84BFc5382aF534df5C7461a, // 1.4.1
            0x29fcB43b46531BcA003ddC8FCB67FFE91900C762,
            0xFf51A5898e281Db6DfC7855790607438dF2ca44b, // 1.5.0
            0xEdd160fEBBD92E350D4D398fb636302fccd67C7e
        ];
        address pointsTo = address(uint160(uint256(vm.load(account, 0))));
        for (uint256 i; i < official.length; ++i) {
            if (pointsTo == official[i]) return true;
        }
        return false;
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

    /// @dev How many of the optional parts the deployment names, and how many there are.
    function _optionalParts(Deployment memory d) private pure returns (uint256 named, uint256 all) {
        address[13] memory parts = [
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
        all = parts.length;
        for (uint256 i; i < all; ++i) {
            if (parts[i] != address(0)) ++named;
        }
    }

    // ------------------------------------------------------------------ checks

    /// @notice Reverts, naming the part, unless everything points where it should and belongs to `owner` or
    ///         is waiting for `owner` to accept it.
    function check(Deployment memory d, address owner) public view {
        require(CREATE2_FACTORY.codehash == FACTORY_CODE, "not the known factory for contracts");
        // the app shows every part the file names, so one that is not checked must not be in it
        (uint256 named, uint256 all) = _optionalParts(d);
        require(named == 0 || named == all, "neither a core nor a full deployment");
        require(named == 0 || !isRealNetwork(block.chainid), "real network: core only");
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
        require(!real || !isOneKey(d.governor), "real network: OWNER must be a multisig");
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
    ///         administrator. A timelock that somebody else can use too has another address.
    function timelockAddress(address governor, uint256 delay, uint256 deployBlock)
        public
        pure
        returns (address)
    {
        address[] memory who = new address[](1);
        who[0] = governor;
        return
            builtAt(
                deployBlock, type(TimelockController).creationCode, abi.encode(delay, who, who, address(0))
            );
    }

    /// @notice Where Deploy puts a contract with this code and these arguments. The block is in the address too,
    ///         so that a file cannot name a later one and leave out what happened before it.
    function builtAt(uint256 deployBlock, bytes memory code, bytes memory args)
        public
        pure
        returns (address)
    {
        return vm.computeCreate2Address(bytes32(deployBlock), keccak256(abi.encodePacked(code, args)));
    }

    /// @notice Reverts, naming the part, unless this repository's code built every contract, with the arguments
    ///         it should have been built with. Its address proves that. A look at the code that is there now
    ///         would not: another constructor can leave the very same code behind, with settings of its own that
    ///         no event tells of. It has to run at the commit the deployment was made from.
    function checkCode(Deployment memory d, address owner) public view {
        bytes memory by = abi.encode(d.deployer);
        _built(d, address(d.treasury), type(Treasury).creationCode, by, "treasury");
        _built(d, address(d.salesOracle), type(SalesFloorOracle).creationCode, by, "sales oracle");
        _built(
            d,
            address(d.vault),
            type(Vault).creationCode,
            abi.encode(d.deployer, d.treasury, d.salesOracle),
            "vault"
        );
        _built(
            d,
            address(d.engine),
            type(BuybackEngine).creationCode,
            abi.encode(d.deployer, d.treasury, d.vault),
            "engine"
        );
        _built(
            d,
            address(d.pledges),
            type(FloorPledgeFactory).creationCode,
            abi.encode(d.treasury, d.weth),
            "pledges"
        );
        _built(
            d,
            address(d.sweeper),
            type(FloorSweeper).creationCode,
            abi.encode(d.engine, d.weth, d.lender),
            "sweeper"
        );
        _builtAdapter(d, owner, d.vaultRandomness, address(d.vault), "vault randomness");
        if (isFull(d)) _checkCodeOfModules(d, owner);
    }

    function _checkCodeOfModules(Deployment memory d, address owner) private view {
        address by = d.deployer;
        address none = address(0);
        bytes memory usual = abi.encode(by, d.treasury);
        bytes memory drawing = abi.encode(by, d.treasury, none);
        _built(d, address(d.points), type(Points).creationCode, abi.encode(by), "points");
        _built(
            d,
            address(d.raffle),
            type(VaultRaffle).creationCode,
            abi.encode(by, d.points, d.vault, none),
            "vault raffle"
        );
        _built(d, address(d.pushOracle), type(PushFloorOracle).creationCode, abi.encode(by), "push oracle");
        _built(d, address(d.marketplace), type(Marketplace).creationCode, usual, "marketplace");
        _built(
            d,
            address(d.prediction),
            type(PredictionMarket).creationCode,
            abi.encode(by, d.treasury, d.pushOracle),
            "prediction market"
        );
        _built(d, address(d.games), type(Games).creationCode, drawing, "games");
        _built(d, address(d.ticketRaffle), type(TicketRaffle).creationCode, drawing, "ticket raffle");
        _built(d, address(d.lottery), type(Lottery).creationCode, drawing, "lottery");
        _built(
            d,
            address(d.licenses),
            type(IPLicenseManager).creationCode,
            abi.encode(by, d.vault, d.treasury),
            "licences"
        );
        _builtAdapter(d, owner, d.randomness, address(d.raffle), "raffle randomness");
        _builtAdapter(d, owner, d.gamesRandomness, address(d.games), "games randomness");
        _builtAdapter(d, owner, d.ticketRaffleRandomness, address(d.ticketRaffle), "ticket raffle randomness");
        _builtAdapter(d, owner, d.lotteryRandomness, address(d.lottery), "lottery randomness");
    }

    function _built(
        Deployment memory d,
        address part,
        bytes memory code,
        bytes memory args,
        string memory name
    ) private view {
        require(
            part == builtAt(d.deployBlock, code, args) && part.code.length != 0,
            string.concat(name, ": not built by this repository's code")
        );
    }

    /// @dev The adapters belong to the owner from the start.
    function _builtAdapter(
        Deployment memory d,
        address owner,
        address adapter,
        address consumer,
        string memory name
    ) private view {
        if (block.chainid == LOCAL) return; // a mock that anyone can answer
        bytes memory args = abi.encode(owner, d.vrfCoordinator, consumer, d.vrfKeyHash, d.vrfSubscription);
        _built(d, adapter, type(ChainlinkVRFRandomness).creationCode, args, name);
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
        console2.log("  deployed by", d.deployer, "in block", d.deployBlock);
        _describeGovernor(d.governor);
        if (d.timelock == address(0)) {
            console2.log("  NO DELAY: the owner acts at once");
        } else {
            uint256 delay = TimelockController(payable(d.timelock)).getMinDelay();
            console2.log("  every owner action waits in public for this many hours:", delay / 1 hours);
        }
        console2.log(
            "  guardian, who can lower or pause a bid at once:",
            d.guardian,
            isOneKey(d.guardian) ? "(a single key)" : ""
        );
        if (d.vault.raffleRenounced()) {
            console2.log("  NFTs can leave the vault only by public auction, for good");
        } else if (address(d.vault.raffle()) == address(0)) {
            console2.log("  no raffle: the owner can still name one, once, and so decide where prizes go");
        } else {
            console2.log("  raffle, which hands out prizes:", address(d.vault.raffle()));
        }
        if (block.chainid == LOCAL) return;
        if (officialCoordinator(block.chainid) == address(0)) {
            console2.log(
                "  THIS SCRIPT DOES NOT KNOW THIS NETWORK: compare these with their own documentation"
            );
            console2.log("    Chainlink's VRF coordinator:", d.vrfCoordinator);
            console2.log("    wrapped ETH:", d.weth);
            console2.log("    the lender of flash loans:", d.lender);
        }
        _describeDraw(d);
    }

    function _describeGovernor(address governor) private view {
        if (!isSafe(governor)) {
            console2.log("  controlled by", governor);
            console2.log(
                isPlainKey(governor)
                    ? "    A SINGLE KEY"
                    : "    a contract this script does not know: be sure that you know who can act for it"
            );
            return;
        }
        ISafe safe = ISafe(governor);
        address[] memory signers = safe.getOwners();
        console2.log("  controlled by the Safe", governor, "version", safe.VERSION());
        console2.log("    signatures it wants:", safe.getThreshold(), "out of", signers.length);
        for (uint256 i; i < signers.length; ++i) {
            console2.log("     ", signers[i]);
        }
        (address[] memory modules,) = safe.getModulesPaginated(address(1), 10);
        for (uint256 i; i < modules.length; ++i) {
            console2.log("    A MODULE CAN ACT FOR IT WITHOUT ANY SIGNATURE:", modules[i]);
        }
        bytes32 guard = vm.load(governor, keccak256("guard_manager.guard.address"));
        if (guard != 0) {
            console2.log("    a guard can refuse what it signs:", address(uint160(uint256(guard))));
        }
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

    /// @notice What was done with the contracts besides deploying them, told by their events. A setting can be
    ///         made for any address, and changed back again, so what the contracts say now cannot show it all.
    /// @param log Every event of the contracts named in `_emitters`, in the order each contract had them
    /// @return before What whoever deployed did before `owner` had accepted. Has to be empty
    /// @return since What the owner did since then, or whoever deployed if that is the owner
    /// @return terms Collections whose bid or lowest auction price was set before `owner` had accepted. Their
    ///         stewards can do that at any time, but so could whoever deployed
    function history(Deployment memory d, address owner, Entry[] memory log)
        public
        pure
        returns (string[] memory before, string[] memory since, string[] memory terms)
    {
        before = new string[](log.length);
        since = new string[](log.length);
        terms = new string[](log.length);
        uint256[3] memory n;
        address[] memory emitters = _emitters(d);
        bool[] memory accepted = new bool[](emitters.length);
        for (uint256 i; i < log.length; ++i) {
            Entry memory e = log[i];
            uint256 k;
            while (emitters[k] != e.emitter) ++k; // reverts for a contract that is none of ours
            (string memory what, bool open) = _told(d, owner, e);
            // the timelock has never been anybody's but the governor's
            bool ownerActs = accepted[k] || e.emitter == d.timelock;
            if (_kind(e) == Ownable.OwnershipTransferred.selector && _topic(e, 2) == owner) {
                accepted[k] = true;
            }
            if (bytes(what).length == 0 || (open && ownerActs)) continue;
            if (open) terms[n[2]++] = what;
            else if (ownerActs) since[n[1]++] = what;
            else before[n[0]++] = what;
        }
        return (_first(before, n[0]), _first(since, n[1]), _first(terms, n[2]));
    }

    /// @dev What an event means: nothing, if a clean deployment has it too or if anybody can cause it. An event
    ///      that is not listed here is told as well, so that nothing passes in silence.
    /// @return what Empty if there is nothing to tell
    /// @return open Whether a collection's steward or the guardian can do it too, not just the owner
    function _told(Deployment memory d, address owner, Entry memory e)
        private
        pure
        returns (string memory what, bool open)
    {
        bytes32 kind = _kind(e);
        if (e.emitter == d.timelock) return (_toldByTimelock(d, e, kind), false);
        if (isFull(d) && e.emitter == address(d.points)) return (_toldByPoints(d, e, kind), false);
        string memory name = _nameOf(d, e.emitter);
        if (kind == Ownable.OwnershipTransferred.selector) {
            // the first one names whoever deployed, and the contract's address proves that already
            if (_topic(e, 1) == address(0) || _topic(e, 2) == owner) return ("", false);
            return (_named(string.concat(name, ": handed to "), _topic(e, 2)), false);
        }
        if (kind == Ownable2Step.OwnershipTransferStarted.selector) {
            if (_topic(e, 2) == owner) return ("", false);
            return (_named(string.concat(name, ": offered to "), _topic(e, 2)), false);
        }
        if (e.emitter == address(d.treasury)) what = _toldByTreasury(d, e, kind);
        else if (e.emitter == address(d.salesOracle)) what = _toldBySalesOracle(d, e, kind);
        else if (e.emitter == address(d.vault)) (what, open) = _toldByVault(d, e, kind);
        else if (e.emitter == address(d.engine)) (what, open) = _toldByEngine(d, e, kind);
        else if (kind == ChainlinkVRFRandomness.ConfigSet.selector) what = "settings changed";
        else what = _unknown(kind);
        if (bytes(what).length != 0) what = string.concat(name, ": ", what);
    }

    function _toldByTreasury(Deployment memory d, Entry memory e, bytes32 kind)
        private
        pure
        returns (string memory)
    {
        if (
            kind == Treasury.Deposited.selector || kind == Treasury.UnallocatedReceived.selector
                || kind == Treasury.Spent.selector || kind == Treasury.ProjectShareAccrued.selector
                || kind == Treasury.ProjectShareClaimed.selector
                || (kind == Treasury.SpenderSet.selector && _topic(e, 1) == address(d.engine))
        ) return "";
        if (kind == Treasury.ProjectShareSet.selector) return _named("project share set for ", _topic(e, 1));
        if (kind == Treasury.Allocated.selector) return _named("unallocated money given to ", _topic(e, 1));
        return _unknown(kind);
    }

    function _toldBySalesOracle(Deployment memory d, Entry memory e, bytes32 kind)
        private
        pure
        returns (string memory)
    {
        if (kind == SalesFloorOracle.SaleRecorded.selector) return "";
        if (kind == SalesFloorOracle.ParamsSet.selector) return "parameters changed";
        if (kind != SalesFloorOracle.ReporterSet.selector) return _unknown(kind);
        address who = _topic(e, 1);
        if (!abi.decode(e.data, (bool))) return _named("no longer a reporter: ", who);
        bool ours = who == address(d.engine) || (isFull(d) && who == address(d.marketplace));
        return ours ? "" : _named("reporter ", who);
    }

    function _toldByVault(Deployment memory d, Entry memory e, bytes32 kind)
        private
        pure
        returns (string memory what, bool open)
    {
        if (
            kind == Vault.Deposited.selector || kind == Vault.AuctionStarted.selector
                || kind == Vault.AuctionSold.selector || kind == Vault.FloorSampled.selector
                || kind == Vault.UnlockRoundRequested.selector || kind == Vault.UnlockRoundSeeded.selector
                || kind == Vault.UnlockRoundExpired.selector || kind == Vault.ReleasedToPlayers.selector
                || kind == Vault.RaffleRenounced.selector
        ) return ("", false);
        if (kind == Vault.MinReserveSet.selector) {
            return (_named("lowest auction price set for ", _topic(e, 1)), true);
        }
        if (kind == Vault.PlayersCollectionSet.selector) {
            return (_named("players' share switched for ", _topic(e, 1)), false);
        }
        if (kind == Vault.PlayersShareSet.selector) return ("players' share changed", false);
        if (kind == Vault.MaxOracleAgeSet.selector) return ("oracle age changed", false);
        if (kind == Vault.Unlocked.selector) {
            return (abi.decode(e.data, (bool)) ? _holding("unlocked ahead of its draw", e) : "", false);
        }
        if (kind == Vault.Relocked.selector) return (_holding("locked again", e), false);
        if (kind == Vault.SentToRaffle.selector) return (_holding("sent to the raffle", e), false);
        if (kind == Vault.RemovedFromPlayers.selector) return (_holding("taken from the players", e), false);
        if (kind == Vault.AuctionCancelled.selector) return (_holding("auction cancelled", e), false);
        address to = _firstWord(e);
        if (kind == Vault.EngineSet.selector) {
            return (to == address(d.engine) ? "" : _named("engine ", to), false);
        }
        if (kind == Vault.RandomnessSet.selector) {
            return (to == d.vaultRandomness ? "" : _named("randomness from ", to), false);
        }
        if (kind == Vault.RaffleSet.selector) {
            return (to != address(0) && to == address(d.raffle) ? "" : _named("raffle ", to), false);
        }
        if (kind == Vault.OracleSet.selector) return (_named("floor prices from ", to), false);
        return (_unknown(kind), false);
    }

    function _toldByEngine(Deployment memory d, Entry memory e, bytes32 kind)
        private
        pure
        returns (string memory what, bool open)
    {
        if (kind == BuybackEngine.Buyback.selector || kind == BuybackEngine.CurveRestarted.selector) {
            return ("", false);
        }
        if (
            kind == BuybackEngine.BidConfigured.selector || kind == BuybackEngine.BidLowered.selector
                || kind == BuybackEngine.BidPaused.selector
        ) return (_named("bid set for ", _topic(e, 1)), true);
        if (kind == BuybackEngine.StewardAppointed.selector) {
            return (_named("steward appointed for ", _topic(e, 1)), false);
        }
        address to = _firstWord(e);
        if (kind == BuybackEngine.SaleRecorderSet.selector) {
            return (to == address(d.salesOracle) ? "" : _named("sales told to ", to), false);
        }
        if (kind == BuybackEngine.GuardianSet.selector) {
            return (to == d.guardian ? "" : _named("guardian ", to), false);
        }
        return (_unknown(kind), false);
    }

    /// @dev Points exist on test networks only. Of their events, just the ones that make a source of points.
    function _toldByPoints(Deployment memory d, Entry memory e, bytes32 kind)
        private
        pure
        returns (string memory)
    {
        address who = _topic(e, 1);
        bool ours = who == address(d.marketplace) || who == address(d.prediction) || who == address(d.games);
        return kind != Points.RateSet.selector || ours ? "" : _named("points: source ", who);
    }

    function _toldByTimelock(Deployment memory d, Entry memory e, bytes32 kind)
        private
        pure
        returns (string memory)
    {
        if (
            kind == TimelockController.CallScheduled.selector // see `_describeQueue`
                || kind == TimelockController.CallSalt.selector
                || kind == TimelockController.Cancelled.selector
        ) {
            return "";
        }
        if (kind == TimelockController.CallExecuted.selector) return _toldByCall(d, e);
        if (kind == TimelockController.MinDelayChange.selector) {
            (uint256 from, uint256 to) = abi.decode(e.data, (uint256, uint256));
            // the first one comes from the construction
            return from == 0 && to == d.timelockDelay
                ? ""
                : string.concat("timelock: delay changed to seconds ", vm.toString(to));
        }
        if (kind == IAccessControl.RoleGranted.selector) {
            address to = _topic(e, 2);
            bool admin = e.topics[1] == bytes32(0);
            return to == (admin ? d.timelock : d.governor) ? "" : _named("timelock: a role for ", to);
        }
        if (kind == IAccessControl.RoleRevoked.selector) {
            return _named("timelock: a role taken from ", _topic(e, 2));
        }
        return string.concat("timelock: ", _unknown(kind));
    }

    /// @dev What the owner does shows in the events of the contract it is done with. Two things do not: an
    ///      auction at a price of the owner's choosing, which looks like any other, and a call to somebody else.
    function _toldByCall(Deployment memory d, Entry memory e) private pure returns (string memory) {
        (address target,, bytes memory data) = abi.decode(e.data, (address, uint256, bytes));
        if (target == address(d.vault) && bytes4(data) == Vault.startExitAuction.selector) {
            return "vault: auction at a price of the owner's choosing";
        }
        (address[] memory owned,) = ownedContracts(d);
        return target == d.timelock || _isAmong(owned, target) ? "" : _named("timelock: a call to ", target);
    }

    function _unknown(bytes32 kind) private pure returns (string memory) {
        return string.concat("an event this script does not know, ", vm.toString(kind));
    }

    function _named(string memory what, address who) private pure returns (string memory) {
        return string.concat(what, vm.toString(who));
    }

    function _holding(string memory what, Entry memory e) private pure returns (string memory) {
        return string.concat(what, ": holding ", vm.toString(uint256(e.topics[1])));
    }

    function _kind(Entry memory e) private pure returns (bytes32) {
        return e.topics.length != 0 ? e.topics[0] : bytes32(0);
    }

    function _topic(Entry memory e, uint256 i) private pure returns (address) {
        return e.topics.length > i ? address(uint160(uint256(e.topics[i]))) : address(0);
    }

    /// @dev The address that is the event's first value outside the topics.
    function _firstWord(Entry memory e) private pure returns (address) {
        return e.data.length >= 32 ? address(uint160(uint256(bytes32(e.data)))) : address(0);
    }

    function _first(string[] memory all, uint256 n) private pure returns (string[] memory some) {
        some = new string[](n);
        for (uint256 i; i < n; ++i) {
            some[i] = all[i];
        }
    }

    /// @notice The contracts whose events are read: whatever has settings in a core deployment, and the points.
    function _emitters(Deployment memory d) internal pure returns (address[] memory emitters) {
        address[7] memory all = [
            address(d.treasury),
            address(d.salesOracle),
            address(d.vault),
            address(d.engine),
            d.vaultRandomness,
            address(d.points),
            d.timelock
        ];
        uint256 n;
        for (uint256 i; i < all.length; ++i) {
            if (all[i] != address(0)) ++n;
        }
        emitters = new address[](n);
        n = 0;
        for (uint256 i; i < all.length; ++i) {
            if (all[i] != address(0)) emitters[n++] = all[i];
        }
    }

    function _nameOf(Deployment memory d, address part) private pure returns (string memory) {
        (address[] memory owned, string[] memory names) = ownedContracts(d);
        for (uint256 i; i < owned.length; ++i) {
            if (owned[i] == part) return names[i];
        }
        return vm.toString(part);
    }

    /// @dev All events of those contracts. Needs an RPC endpoint. Many public ones answer for a limited number of
    ///      blocks at a time: set LOG_RANGE to that number.
    function _events(Deployment memory d) internal view returns (Entry[] memory log) {
        uint256 range = vm.envOr("LOG_RANGE", block.number - d.deployBlock + 1);
        address[] memory emitters = _emitters(d);
        log = new Entry[](0);
        for (uint256 i; i < emitters.length; ++i) {
            if (block.chainid == LOCAL && _isMock(d, emitters[i])) continue;
            for (uint256 from = d.deployBlock; from <= block.number; from += range) {
                uint256 to = from + range - 1 < block.number ? from + range - 1 : block.number;
                log = _join(log, vm.eth_getLogs(from, to, emitters[i], new bytes32[](0)));
            }
            require(
                _begins(log, emitters[i]), "deployBlock is later than the deployment, or events are missing"
            );
        }
    }

    /// @dev Whether a contract's first event is there: the one that names its first owner, or for a timelock the
    ///      one that makes it its own administrator. None that comes later can look like that.
    function _begins(Entry[] memory log, address emitter) internal pure returns (bool) {
        for (uint256 i; i < log.length; ++i) {
            if (log[i].emitter != emitter) continue;
            bytes32[] memory t = log[i].topics;
            if (t.length == 3 && t[0] == Ownable.OwnershipTransferred.selector && t[1] == 0) return true;
            if (t.length == 4 && t[0] == IAccessControl.RoleGranted.selector && _topic(log[i], 2) == emitter)
            {
                return true;
            }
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
            all[log.length + j] = Entry(part[j].emitter, part[j].topics, part[j].data);
        }
    }

    function _list(string memory title, string[] memory lines) internal pure {
        console2.log(title, lines.length);
        for (uint256 i; i < lines.length; ++i) {
            console2.log("  ", lines[i]);
        }
    }

    /// @dev What the owner has announced through the timelock and not done yet.
    function _describeQueue(Deployment memory d, Entry[] memory log) internal view {
        if (d.timelock == address(0)) return;
        TimelockController timelock = TimelockController(payable(d.timelock));
        for (uint256 i; i < log.length; ++i) {
            if (log[i].emitter != d.timelock || _kind(log[i]) != TimelockController.CallScheduled.selector) {
                continue;
            }
            bytes32 id = log[i].topics[1];
            if (!timelock.isOperationPending(id)) continue;
            (address target,, bytes memory data,,) =
                abi.decode(log[i].data, (address, uint256, bytes, bytes32, uint256));
            console2.log("Announced by the owner, possible from the time", timelock.getTimestamp(id));
            console2.log("  ", _nameOf(d, target), vm.toString(data));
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
        vm.serializeBytes32(key, "vrfKeyHash", d.vrfKeyHash);
        // as text: the number is larger than what most readers of JSON can hold
        vm.serializeString(key, "vrfSubscription", vm.toString(d.vrfSubscription));
        vm.serializeAddress(key, "deployer", d.deployer);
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
        d.vrfKeyHash = json.readBytes32(".vrfKeyHash");
        d.vrfSubscription = vm.parseUint(json.readString(".vrfSubscription"));
        d.deployer = json.readAddress(".deployer");
        d.deployBlock = json.readUint(".deployBlock");
        owner = json.readAddress(".owner");
    }
}
