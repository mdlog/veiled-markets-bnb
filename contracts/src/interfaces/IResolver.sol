// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// @notice Something that answers a market's question. Outcomes: 1 = YES, 2 = NO, 3 = INVALID.
interface IResolver {
    /// @notice Registers a question and returns its id. `data` is the resolver's own encoding.
    function open(bytes calldata data) external returns (bytes32 questionId);

    /// @notice The answer, once there is one.
    function resultOf(bytes32 questionId) external view returns (bool resolved, uint8 outcome);
}
