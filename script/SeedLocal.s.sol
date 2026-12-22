// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {SeedBase} from "./SeedBase.sol";
import {stdJson} from "forge-std/StdJson.sol";

/// @notice Local chains only. Run after Deploy with the same account. Deploys a test collection and
///         leaves the protocol in a state worth looking at: tokens minted to the deployer, a funded
///         floor bid, a pledge with some income waiting, open offers, a funded house, a raffle, a
///         lottery and an open prediction market.
contract SeedLocal is SeedBase {
    using stdJson for string;

    function run() external {
        require(block.chainid == 31337, "local chain only");
        _seed(
            Terms({
                unit: 1 ether,
                growthBpsPerDay: 1_000, // +10% a day
                stepDownBps: 500, // -5% after each fill
                cooldown: 0,
                budget: 5 ether,
                bankroll: 50 ether
            })
        );
        string memory json = vm.readFile("deployments/31337.json");
        if (json.readAddress(".predictionMarket") != address(0)) {
            _predictions(json, json.readAddress(".demoCollection"), 1 ether);
        }
    }
}
