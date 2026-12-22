// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// @notice Something that answers a market's question. Outcomes: 1 = YES, 2 = NO, 3 = INVALID.
interface IResolver {
    /// @notice Registers a question. `data` is the resolver's own encoding.
    /// @return questionId the question's id
    /// @return decidedFrom the earliest moment anybody can know the answer. A market must stop trading by then.
    /// @return answersBy when the resolver will have answered if everything works. A market must wait that long
    ///         before it can be cancelled as unresolved.
    function open(bytes calldata data) external returns (bytes32 questionId, uint64 decidedFrom, uint64 answersBy);

    /// @notice The answer, once there is one.
    function resultOf(bytes32 questionId) external view returns (bool resolved, uint8 outcome);
}
