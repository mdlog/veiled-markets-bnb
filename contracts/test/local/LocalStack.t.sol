// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";

/// @notice Not a test of the contracts: running it against a local anvil node installs the cleartext FHEVM stack
///         there (the library deploys it on first contact), so the deploy script, the keeper and the web app can be
///         run end to end on a laptop.  LOCAL_STACK=1 forge test --match-path test/local/LocalStack.t.sol
contract LocalStackTest is TestFhevm {
    function test_installTheCleartextStackOnAnvil() public {
        if (!vm.envOr("LOCAL_STACK", false)) {
            vm.skip(true);
            return;
        }
        fhevm.createSelectFork(getFhevmChain("anvil"));
        assertGt(block.chainid, 0);
    }
}
