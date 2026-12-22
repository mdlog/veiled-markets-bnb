// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {euint64} from "@fhevm/solidity/lib/FHE.sol";

/// @notice The part of an ERC-7984 wrapper (OpenZeppelin Confidential Contracts) that the markets use.
/// @dev `wrap` is declared without a return value so that wrappers of any version decode.
interface IConfidentialToken {
    function underlying() external view returns (address);
    function rate() external view returns (uint256);
    function wrap(address to, uint256 amount) external;
    function confidentialBalanceOf(address account) external view returns (euint64);
    function isOperator(address holder, address spender) external view returns (bool);
    function confidentialTransfer(address to, euint64 amount) external returns (euint64 transferred);
    function confidentialTransferFrom(address from, address to, euint64 amount) external returns (euint64 transferred);
}
