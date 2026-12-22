// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {SeedBase} from "./SeedBase.sol";

/// @notice Test networks only. The same as SeedLocal in thousandths: one "ETH" of the demo is 0.001 test
///         ETH, so the whole seed costs less than 0.04 test ETH. The bid opens at 0.0001 and reaches its base
///         of 0.0009 in about 19 hours. From there it climbs and falls faster than it would on a real network,
///         so that testers see it move within an hour.
///
///         Prediction markets are left closed: they need somebody to report prices.
contract SeedTestnet is SeedBase {
    function run() external {
        require(block.chainid == 11155111 || block.chainid == 84532, "test networks only");
        _seed(
            Terms({
                unit: 0.001 ether,
                growthBpsPerDay: 5_000, // half the base a day
                stepDownBps: 1_500, // -15% after each fill
                budget: 0.01 ether, // about a dozen sales
                bankroll: 0.02 ether
            })
        );
    }
}
