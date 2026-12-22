// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {Treasury} from "../src/Treasury.sol";
import {Marketplace} from "../src/Marketplace.sol";
import {BuybackEngine} from "../src/BuybackEngine.sol";
import {PredictionMarket} from "../src/PredictionMarket.sol";
import {Games} from "../src/Games.sol";
import {Vault} from "../src/Vault.sol";
import {TicketRaffle} from "../src/TicketRaffle.sol";
import {Lottery} from "../src/Lottery.sol";

/// @notice Onboards an NFT collection in one run, the optional modules included.
///
/// A project does not need this script to open its own floor bid: the owner of the NFT contract calls
/// `BuybackEngine.configureBid`, `setMinBid` and `Vault.setMinReserve` itself. What needs the protocol
/// owner is everything else here, so run it before ownership is handed to a multisig or timelock, or
/// have that owner submit the same calls. Licence tiers are set separately with
/// `IPLicenseManager.setTier`. Parts that are not deployed are skipped.
///
/// Environment:
///   COLLECTION           the ERC-721 contract
///   BID_BASE             starting floor bid in wei; set it below the current floor. An open bid can
///                        only be lowered by hand, never raised, so do not start above the market.
///   BID_MAX              hard cap on the floor bid in wei
///   BID_GROWTH_BPS_DAY   daily rise of the bid in basis points (default 1000 = 10%, at most 10000)
///   BID_STEP_DOWN_BPS    drop after each fill in basis points (default 1500 = 15%)
///   MIN_AUCTION_RESERVE  in wei: the lowest reserve for vault auctions of this collection. Required:
///                        it is the protection against a manipulated oracle and a cheaply bought token.
///   MIN_BID_BPS          optional: no buyback below this share of the current base (default 1000 = 10%)
///   PLAYERS_SHARE        optional (default false): one in five purchases goes to the points raffle
///   PROJECT_RECIPIENT    optional: address that receives the project's share of FloorGuard's own fees
///   PROJECT_SHARE_BPS    optional: that share in basis points, at most 5000
///   ENABLE_PREDICTIONS   optional (default false). Only enable with a trustworthy oracle price.
///   ENABLE_GAMES         optional (default false)
///   LOTTERY_TICKET_PRICE optional, in wei: starts a weekly lottery for the collection at this price
///   ENABLE_TICKET_RAFFLES optional (default false): lets holders raffle tokens of this collection
contract AddCollection is Script {
    using stdJson for string;

    function run() external {
        string memory json = vm.readFile(string.concat("deployments/", vm.toString(block.chainid), ".json"));
        address collection = vm.envAddress("COLLECTION");
        BuybackEngine engine = BuybackEngine(json.readAddress(".buybackEngine"));
        Vault vault = Vault(json.readAddress(".vault"));

        vm.startBroadcast();
        engine.configureBid(
            collection,
            uint128(vm.envUint("BID_BASE")),
            uint128(vm.envUint("BID_MAX")),
            uint16(vm.envOr("BID_GROWTH_BPS_DAY", uint256(1_000))),
            uint16(vm.envOr("BID_STEP_DOWN_BPS", uint256(1_500))),
            true
        );
        // Required: without it a holding bought cheaply could later be auctioned cheaply.
        vault.setMinReserve(collection, vm.envUint("MIN_AUCTION_RESERVE"));
        uint256 minBidBps = vm.envOr("MIN_BID_BPS", uint256(0));
        if (minBidBps != 0) engine.setMinBid(collection, minBidBps);
        if (vm.envOr("PLAYERS_SHARE", false)) vault.setPlayersCollection(collection, true);
        address projectRecipient = vm.envOr("PROJECT_RECIPIENT", address(0));
        if (projectRecipient != address(0)) {
            Treasury(payable(json.readAddress(".treasury")))
                .setProjectShare(collection, projectRecipient, uint16(vm.envUint("PROJECT_SHARE_BPS")));
        }
        _modules(json, collection);
        vm.stopBroadcast();
        console2.log("Collection onboarded", collection);
    }

    function _modules(string memory json, address collection) private {
        address module = json.readAddress(".marketplace");
        if (module != address(0)) Marketplace(module).setCollectionSupport(collection, true);

        module = json.readAddress(".predictionMarket");
        if (module != address(0) && vm.envOr("ENABLE_PREDICTIONS", false)) {
            PredictionMarket(module).setCollectionSupport(collection, true);
        }
        module = json.readAddress(".ticketRaffle");
        if (module != address(0) && vm.envOr("ENABLE_TICKET_RAFFLES", false)) {
            TicketRaffle(module).setCollectionSupport(collection, true);
        }
        module = json.readAddress(".lottery");
        uint256 lotteryTicketPrice = vm.envOr("LOTTERY_TICKET_PRICE", uint256(0));
        if (module != address(0) && lotteryTicketPrice != 0) {
            Lottery(module).setConfig(collection, uint128(lotteryTicketPrice), 7 days, true);
        }
        module = json.readAddress(".games");
        if (module != address(0) && vm.envOr("ENABLE_GAMES", false)) {
            Games(module).setCollectionSupport(collection, true);
        }
    }
}
