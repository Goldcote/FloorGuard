// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Script.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {DeploymentBase} from "./DeploymentBase.sol";

/// @notice Finishes the handover started by Deploy. First it checks the contracts as they are on the chain:
///         that each one was built by this repository's code with the right arguments, points where it should,
///         is on its way to the right owner, and that the deployer did nothing with it that a clean
///         deployment does not do. Then it accepts all of them.
///
///         It takes nothing from the deployer on trust but the facts it prints: who controls the protocol,
///         who the guardian is, who pays for the randomness. Whoever signs has to know that these are right.
///         The deployer can still act between this check and the acceptance, so run
///         script/CheckDeployment.s.sol afterwards, before any money goes in.
///
/// Without a timelock it accepts at once. With one, run it twice: `STEP=schedule` queues the acceptance, and
/// after the delay `STEP=execute` carries it out.
///
/// If OWNER is a plain key, broadcast it from that key. If it is a multisig, run it without `--broadcast`:
/// it writes the calls to `deployments/safe/`, in the format that the Transaction Builder of the Safe app
/// opens, for the signers to look at and sign.
contract AcceptOwnership is DeploymentBase {
    bytes32 internal constant SALT = keccak256("floorguard.acceptOwnership");

    function run() external {
        (Deployment memory d, address owner) = _read();
        check(d, owner);
        checkCode(d, owner);
        (string[] memory before, string[] memory since, string[] memory terms) = history(d, owner, _events(d));
        for (uint256 i; i < before.length; ++i) {
            console2.log("Unexpected:", before[i]);
        }
        // on a test network the deployer may have opened a test collection, see script/SeedTestnet.s.sol
        bool matters = isRealNetwork(block.chainid);
        require(before.length == 0 || !matters, "the deployer did more than a clean deployment does");
        console2.log("Built by this repository's code, and pointing where it should. Owner:", owner);
        _describe(d);
        if (terms.length != 0) _list("  Look at these terms, the deployer may have set them:", terms);
        if (since.length != 0) _list("  Done by the owner already:", since);

        address[] memory targets = waiting(d, owner);
        if (targets.length == 0) {
            console2.log("Everything has been accepted already.");
            return;
        }
        console2.log("Once it is accepted, run script/CheckDeployment.s.sol before any money goes in.");
        console2.log("Contracts to accept:", targets.length);

        (address[] memory to, bytes[] memory data) = _calls(d, targets);
        if (isPlainKey(d.governor)) {
            vm.startBroadcast();
            for (uint256 i; i < to.length; ++i) {
                (bool ok, bytes memory reason) = to[i].call(data[i]);
                if (!ok) {
                    assembly ("memory-safe") {
                        revert(add(reason, 32), mload(reason))
                    }
                }
            }
            vm.stopBroadcast();
        } else {
            _writeSafeBatch(to, data);
        }
    }

    /// @notice The contracts that `owner` still has to accept.
    function waiting(Deployment memory d, address owner) public view returns (address[] memory targets) {
        (address[] memory owned,) = ownedContracts(d);
        uint256 n;
        for (uint256 i; i < owned.length; ++i) {
            bool mock = block.chainid == LOCAL && _isMock(d, owned[i]);
            if (!mock && _waiting(owned[i], owner)) owned[n++] = owned[i];
        }
        targets = new address[](n);
        for (uint256 i; i < n; ++i) {
            targets[i] = owned[i];
        }
    }

    function _calls(Deployment memory d, address[] memory targets)
        private
        view
        returns (address[] memory to, bytes[] memory data)
    {
        bytes[] memory accepts = new bytes[](targets.length);
        for (uint256 i; i < targets.length; ++i) {
            accepts[i] = abi.encodeCall(Ownable2Step.acceptOwnership, ());
        }
        if (d.timelock == address(0)) return (targets, accepts);

        TimelockController timelock = TimelockController(payable(d.timelock));
        uint256[] memory none = new uint256[](targets.length);
        to = new address[](1);
        to[0] = d.timelock;
        data = new bytes[](1);
        bytes32 step = keccak256(bytes(vm.envString("STEP")));
        if (step == keccak256("schedule")) {
            data[0] = abi.encodeCall(
                timelock.scheduleBatch, (targets, none, accepts, bytes32(0), SALT, timelock.getMinDelay())
            );
        } else {
            require(step == keccak256("execute"), "STEP must be schedule or execute");
            data[0] = abi.encodeCall(timelock.executeBatch, (targets, none, accepts, bytes32(0), SALT));
        }
    }

    function _writeSafeBatch(address[] memory to, bytes[] memory data) private {
        string memory chain = vm.toString(block.chainid);
        string memory calls;
        for (uint256 i; i < to.length; ++i) {
            calls = string.concat(
                calls,
                i == 0 ? "" : ",",
                '{"to":"',
                vm.toString(to[i]),
                '","value":"0","data":"',
                vm.toString(data[i]),
                '","contractMethod":null,"contractInputsValues":null}'
            );
        }
        string memory step = vm.envOr("STEP", string("accept"));
        string memory path = string.concat("deployments/safe/", chain, "-ownership-", step, ".json");
        vm.createDir("deployments/safe", true);
        vm.writeFile(
            path,
            string.concat(
                '{"version":"1.0","chainId":"',
                chain,
                '","meta":{"name":"FloorGuard: accept ownership (',
                step,
                ')"},"transactions":[',
                calls,
                "]}"
            )
        );
        console2.log("For the multisig, open this in the Safe app's Transaction Builder:", path);
    }
}
