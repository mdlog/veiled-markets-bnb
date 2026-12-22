// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IResolver} from "../interfaces/IResolver.sol";

interface IPriceFeed {
    function decimals() external view returns (uint8);
    function description() external view returns (string memory);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
    function getRoundData(uint80 roundId) external view returns (uint80, int256, uint256, uint256, uint80);
}

/// @title ChainlinkResolver
/// @notice Answers "is the price above the strike at time T?" from a Chainlink feed. Nobody votes and nobody is
///         trusted with the answer: anyone submits the round that was the latest at T and the contract checks it.
contract ChainlinkResolver is IResolver, Ownable2Step {
    struct Question {
        address feed;
        int256 strike;
        uint64 resolveTime;
        uint8 outcome;
        int256 answer;
        uint80 roundId;
    }

    mapping(bytes32 id => Question) public questions;
    mapping(address feed => bool) public feedAllowed;
    uint256 public count;

    event FeedSet(address indexed feed, bool allowed);
    event QuestionOpened(bytes32 indexed id, address indexed feed, int256 strike, uint64 resolveTime);
    event QuestionSettled(bytes32 indexed id, uint80 roundId, int256 answer, uint8 outcome);

    error FeedNotAllowed();
    error BadTime();
    error BadPrice();
    error UnknownQuestion();
    error AlreadySettled();
    error RoundAfterTime();
    error NotLastRoundBeforeTime();

    /// @notice A question can be settled once the feed has reported after its time. A market waits this long for
    ///         that before it can be cancelled as unresolved.
    uint64 public constant ANSWER_GRACE = 2 hours;

    constructor(address owner_, address[] memory feeds) Ownable(owner_) {
        for (uint256 i; i < feeds.length; ++i) {
            feedAllowed[feeds[i]] = true;
            emit FeedSet(feeds[i], true);
        }
    }

    function setFeed(address feed, bool allowed) external onlyOwner {
        feedAllowed[feed] = allowed;
        emit FeedSet(feed, allowed);
    }

    /// @param data abi.encode(address feed, int256 strike, uint64 resolveTime). A strike of zero means the feed's
    ///        price now, for "will it be higher than it is now" rounds.
    /// @return id the question's id
    /// @return decidedFrom the resolve time: a market must stop trading by then
    /// @return answersBy the resolve time plus `ANSWER_GRACE`, for the feed to report once more
    function open(bytes calldata data) external returns (bytes32 id, uint64 decidedFrom, uint64 answersBy) {
        (address feed, int256 strike, uint64 resolveTime) = abi.decode(data, (address, int256, uint64));
        if (!feedAllowed[feed]) revert FeedNotAllowed();
        if (resolveTime <= block.timestamp) revert BadTime();
        if (strike == 0) (, strike,,,) = IPriceFeed(feed).latestRoundData();
        if (strike <= 0) revert BadPrice();
        id = bytes32(++count);
        questions[id] = Question(feed, strike, resolveTime, 0, 0, 0);
        emit QuestionOpened(id, feed, strike, resolveTime);
        return (id, resolveTime, resolveTime + ANSWER_GRACE);
    }

    /// @notice Settles a question with the feed round that was the latest at its resolve time: that round was
    ///         updated at or before the time and the next round after it.
    function settle(bytes32 id, uint80 roundId) external {
        Question storage q = questions[id];
        if (q.feed == address(0)) revert UnknownQuestion();
        if (q.outcome != 0) revert AlreadySettled();
        (, int256 answer,, uint256 updatedAt,) = IPriceFeed(q.feed).getRoundData(roundId);
        if (updatedAt == 0 || updatedAt > q.resolveTime) revert RoundAfterTime();
        (,,, uint256 nextAt,) = IPriceFeed(q.feed).getRoundData(roundId + 1);
        if (nextAt <= q.resolveTime) revert NotLastRoundBeforeTime();
        if (answer <= 0) revert BadPrice();
        q.answer = answer;
        q.roundId = roundId;
        q.outcome = answer > q.strike ? 1 : 2;
        emit QuestionSettled(id, roundId, answer, q.outcome);
    }

    function resultOf(bytes32 id) external view returns (bool resolved, uint8 outcome) {
        outcome = questions[id].outcome;
        resolved = outcome != 0;
    }
}
