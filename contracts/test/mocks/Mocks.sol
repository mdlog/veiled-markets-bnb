// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {
    ERC7984ERC20Wrapper
} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {IResolver} from "../../src/interfaces/IResolver.sol";

contract MockUSDC is ERC20 {
    constructor() ERC20("USD Coin (Mock)", "USDCMock") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev The same OpenZeppelin wrapper as the cUSDCMock on BSC testnet, with a switch that makes transfers move zero.
contract MockCUSDC is ERC7984ERC20Wrapper, ZamaBscConfig {
    constructor(IERC20 underlying_)
        ERC7984("Confidential USDC (Mock)", "cUSDCMock", "")
        ERC7984ERC20Wrapper(underlying_)
    {}
}

contract MockResolver is IResolver {
    mapping(bytes32 => uint8) public outcomes;
    uint256 public count;

    /// @dev No times of its own: any market times are accepted, unless a test sets them.
    uint64 public decidedFrom = type(uint64).max;
    uint64 public answersBy;

    function setTimes(uint64 decidedFrom_, uint64 answersBy_) external {
        (decidedFrom, answersBy) = (decidedFrom_, answersBy_);
    }

    function open(bytes calldata) external returns (bytes32 id, uint64, uint64) {
        id = bytes32(++count);
        return (id, decidedFrom, answersBy);
    }

    function set(bytes32 id, uint8 outcome) external {
        outcomes[id] = outcome;
    }

    function resultOf(bytes32 id) external view returns (bool, uint8) {
        return (outcomes[id] != 0, outcomes[id]);
    }
}

contract MockFeed {
    struct Round {
        int256 answer;
        uint256 updatedAt;
    }

    mapping(uint80 => Round) public rounds;
    uint80 public latest;

    function push(int256 answer, uint256 updatedAt) external {
        rounds[++latest] = Round(answer, updatedAt);
    }

    function decimals() external pure returns (uint8) {
        return 8;
    }

    function description() external pure returns (string memory) {
        return "BTC / USD";
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        Round memory r = rounds[latest];
        return (latest, r.answer, r.updatedAt, r.updatedAt, latest);
    }

    function getRoundData(uint80 id) external view returns (uint80, int256, uint256, uint256, uint80) {
        Round memory r = rounds[id];
        require(r.updatedAt != 0, "No data present");
        return (id, r.answer, r.updatedAt, r.updatedAt, id);
    }
}
