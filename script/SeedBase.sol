// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {Treasury} from "../src/Treasury.sol";
import {Marketplace} from "../src/Marketplace.sol";
import {BuybackEngine} from "../src/BuybackEngine.sol";
import {Vault} from "../src/Vault.sol";
import {PredictionMarket} from "../src/PredictionMarket.sol";
import {Games} from "../src/Games.sol";
import {TicketRaffle} from "../src/TicketRaffle.sol";
import {Lottery} from "../src/Lottery.sol";
import {IPLicenseManager} from "../src/IPLicenseManager.sol";
import {FloorPledge} from "../src/FloorPledge.sol";
import {FloorPledgeFactory} from "../src/FloorPledgeFactory.sol";
import {PushFloorOracle} from "../src/oracles/PushFloorOracle.sol";
import {TestCollection} from "../src/testnet/TestCollection.sol";

/// @dev Puts a fresh deployment into a state worth looking at: a free test collection with its royalties
///      pledged to its own floor, a funded floor bid, open offers and one of everything optional that
///      is deployed. Every amount is a multiple of `unit`, one "ETH" of the demo.
///      Run after Deploy with the same account, while it still owns the contracts.
abstract contract SeedBase is Script {
    using stdJson for string;

    struct Terms {
        uint256 unit;
        uint16 growthBpsPerDay;
        uint16 stepDownBps;
        uint256 budget;
        uint256 bankroll;
    }

    function _seed(Terms memory t) internal {
        uint256 unit = t.unit;
        string memory path = string.concat("deployments/", vm.toString(block.chainid), ".json");
        string memory json = vm.readFile(path);
        BuybackEngine engine = BuybackEngine(json.readAddress(".buybackEngine"));
        FloorPledgeFactory factory = FloorPledgeFactory(json.readAddress(".floorPledgeFactory"));

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        TestCollection nft = new TestCollection(deployer);
        nft.mint(5);
        nft.mint(5);

        // the floor bid climbs to 0.9 in steps of a doubling every six hours, and is capped at 1.5
        engine.configureBid(
            address(nft),
            uint128(unit * 9 / 10),
            uint128(unit * 3 / 2),
            t.growthBpsPerDay,
            t.stepDownBps,
            true
        );
        nft.setApprovalForAll(address(engine), true);
        Treasury(payable(json.readAddress(".treasury"))).deposit{value: t.budget}(address(nft));
        Vault(json.readAddress(".vault")).setPlayersCollection(address(nft), true);

        // the collection's royalties, all of them, go to its floor; a little has already come in
        FloorPledge pledge = factory.create(address(nft), 10_000, 0);
        nft.setRoyalty(address(pledge), 500);
        (bool ok,) = address(pledge).call{value: unit / 5}("");
        require(ok, "pledge refused ETH");

        _marketplace(json, nft, unit);
        _games(json, nft, t);
        _raffleAndLicences(json, nft, unit);
        vm.stopBroadcast();

        vm.writeJson(vm.toString(address(nft)), path, ".demoCollection");
        console2.log("Test collection", address(nft));
        console2.log("Its pledge", address(pledge));
    }

    function _marketplace(string memory json, TestCollection nft, uint256 unit) private {
        address module = json.readAddress(".marketplace");
        if (module == address(0)) return;
        Marketplace marketplace = Marketplace(module);
        marketplace.setCollectionSupport(address(nft), true);
        nft.setApprovalForAll(module, true);
        marketplace.makeCollectionOffer{value: 3 * unit}(address(nft), 3, block.timestamp + 7 days);
        marketplace.makeOffer{value: 2 * unit}(address(nft), 7, block.timestamp + 7 days);
    }

    function _games(string memory json, TestCollection nft, Terms memory t) private {
        address module = json.readAddress(".games");
        if (module == address(0)) return;
        Games games = Games(module);
        games.setCollectionSupport(address(nft), true);
        if (t.unit < 1 ether) games.setParams(games.edgeBps(), t.unit / 1_000, games.maxExposureBps());
        games.fundBankroll{value: t.bankroll}();
    }

    /// @dev Prediction markets need someone to report prices, so only the local seed opens one.
    function _predictions(string memory json, address collection, uint256 unit) internal {
        PushFloorOracle pushOracle = PushFloorOracle(json.readAddress(".pushFloorOracle"));
        PredictionMarket prediction = PredictionMarket(json.readAddress(".predictionMarket"));
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        pushOracle.setReporter(deployer, true);
        pushOracle.pushFloor(collection, unit);
        prediction.setCollectionSupport(collection, true);
        uint256 marketId = prediction.createMarket(collection, 2 hours, 1 days);
        prediction.placeBet{value: unit / 2}(marketId, true);
        prediction.placeBet{value: unit * 3 / 10}(marketId, false);
        vm.stopBroadcast();
    }

    function _raffleAndLicences(string memory json, TestCollection nft, uint256 unit) private {
        address module = json.readAddress(".ticketRaffle");
        if (module != address(0)) {
            // token 10 is raffled: 0.05 a ticket, 5 to 40 tickets, for three days
            TicketRaffle ticketRaffle = TicketRaffle(module);
            ticketRaffle.setCollectionSupport(address(nft), true);
            if (unit < 1 ether) ticketRaffle.setParams(ticketRaffle.feeBps(), unit / 20);
            nft.setApprovalForAll(module, true);
            uint256 raffleId = ticketRaffle.create(address(nft), 10, uint128(unit / 20), 5, 40, 3 days);
            ticketRaffle.buy{value: unit / 10}(raffleId, 2);
        }
        module = json.readAddress(".ipLicenseManager");
        if (module != address(0)) {
            // licence tiers for vault NFTs of the test collection: 0 personal (free), 1 creator, 2 commercial
            IPLicenseManager licenses = IPLicenseManager(module);
            licenses.setTier(address(nft), 0, 0, 30 days, true);
            licenses.setTier(address(nft), 1, uint128(unit / 10), 90 days, true);
            licenses.setTier(address(nft), 2, uint128(unit / 2), 365 days, true);
        }
        module = json.readAddress(".lottery");
        if (module != address(0)) {
            // a weekly lottery at 0.01 a ticket, with a few tickets already sold
            Lottery lottery = Lottery(module);
            if (unit < 1 ether) lottery.setParams(lottery.feeBps(), unit / 20); // the pot below which it refunds
            lottery.setConfig(address(nft), uint128(unit / 100), 7 days, true);
            lottery.buy{value: unit / 20}(address(nft), 5);
        }
    }
}
