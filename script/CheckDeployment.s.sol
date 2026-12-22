// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Script.sol";
import {DeploymentBase} from "./DeploymentBase.sol";

/// @notice Lets anyone check a deployment against `deployments/<chainId>.json`. It sends nothing and needs
///         no key: `forge script script/CheckDeployment.s.sol --rpc-url <url>`, at the commit the deployment
///         was made from. If the endpoint refuses to search so many blocks at once, set LOG_RANGE to the
///         number it allows.
///
///         It reverts if any contract was not built by this repository's code with the right arguments, points
///         somewhere else than it should, or belongs to somebody else. It names everything that was done with
///         the contracts and that a clean deployment does not do, and prints who holds which key, which only
///         people can judge.
///
///         Run it again after the new owner has accepted and before any money goes in: until that moment the
///         deployer can still change things.
contract CheckDeployment is DeploymentBase {
    function run() external view {
        (Deployment memory d, address owner) = _read();
        check(d, owner);
        checkCode(d, owner);
        console2.log("Built by this repository's code, and pointing where it should. Owner:", owner);
        _describe(d);
        (address[] memory owned, string[] memory names) = ownedContracts(d);
        uint256 waiting;
        for (uint256 i; i < owned.length; ++i) {
            if (block.chainid == LOCAL && _isMock(d, owned[i])) continue;
            if (!_waiting(owned[i], owner)) continue;
            ++waiting;
            console2.log("  not accepted yet:", names[i], owned[i]);
        }
        Entry[] memory log = _events(d);
        (string[] memory before, string[] memory since, string[] memory terms) = history(d, owner, log);
        _list("Done by the deployer besides the deployment:", before);
        _list("Terms of collections, set by their stewards or by the deployer:", terms);
        _list("Done by the owner since:", since);
        _describeQueue(d, log);
        if (waiting != 0) {
            console2.log("NOT READY FOR MONEY: the deployer can still change what has not been accepted.");
        }
        if (before.length != 0 && isRealNetwork(block.chainid)) {
            console2.log("NOT READY FOR MONEY: the deployer did more than deploy. Deploy again.");
        }
    }
}
