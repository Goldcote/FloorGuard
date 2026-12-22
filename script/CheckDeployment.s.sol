// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Script.sol";
import {DeploymentBase} from "./DeploymentBase.sol";

/// @notice Lets anyone check a deployment against `deployments/<chainId>.json`. It sends nothing and needs
///         no key: `forge script script/CheckDeployment.s.sol --rpc-url <url>`. If the endpoint refuses to
///         search so many blocks at once, set LOG_RANGE to the number it allows.
///
///         It reverts if any contract points somewhere else than the file says or belongs to somebody else,
///         and lists every permission that was given out since the deployment.
contract CheckDeployment is DeploymentBase {
    function run() external view {
        (Deployment memory d, address owner) = _read();
        check(d, owner);
        console2.log("Every contract points where it should. Owner:", owner);
        (address[] memory owned, string[] memory names) = ownedContracts(d);
        for (uint256 i; i < owned.length; ++i) {
            if (block.chainid == LOCAL && _isMock(d, owned[i])) continue;
            if (_waiting(owned[i], owner)) console2.log("  not accepted yet:", names[i], owned[i]);
        }
        string[] memory found = extras(d, _events(d));
        console2.log("Permissions given out since the deployment:", found.length);
        for (uint256 i; i < found.length; ++i) {
            console2.log("  ", found[i]);
        }
    }
}
