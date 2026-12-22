// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {Treasury} from "../src/Treasury.sol";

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

    function test_realNetworksNeedADelayAndAMultisig() public {
        vm.expectRevert("VRF_COORDINATOR required");
        script.checkSafety(true, false, multisig, 2 days, address(0));
        vm.expectRevert("real network: TIMELOCK_DELAY of at least 2 days required");
        script.checkSafety(true, false, multisig, 0, VRF);
        vm.expectRevert("real network: TIMELOCK_DELAY of at least 2 days required");
        script.checkSafety(true, false, multisig, 2 days - 1, VRF);
        vm.expectRevert("real network: OWNER must be a contract, such as a multisig");
        script.checkSafety(true, false, makeAddr("a plain key"), 2 days, VRF);
        script.checkSafety(true, false, multisig, 2 days, VRF);
    }

    function test_testNetworksOnlyNeedRandomness() public {
        address key = makeAddr("a plain key");
        vm.expectRevert("VRF_COORDINATOR required");
        script.checkSafety(false, false, key, 0, address(0));
        script.checkSafety(false, false, key, 0, VRF);
        script.checkSafety(false, true, key, 0, address(0)); // a local chain gets a mock
    }

    function test_profiles() public {
        assertTrue(script.isFull("full"));
        assertFalse(script.isFull("core"));
        vm.expectRevert("PROFILE must be core or full");
        script.isFull("Core");
    }
}
