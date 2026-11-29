// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAggregatorV3} from "./IAggregatorV3.sol";

/// @notice Mirror of a Base mainnet Chainlink NAV feed for chains where that feed does not exist
///         (local replay chain, Base Sepolia). The relayer copies real rounds with their original
///         round ids, answers and timestamps, so every mirrored round can be checked against the
///         mainnet proxy at `source`. On Base mainnet, GapMarket reads the real proxy instead.
contract ReplayFeed is IAggregatorV3 {
    struct Round { int256 answer; uint64 startedAt; uint64 updatedAt; }

    address public immutable relayer;
    address public immutable source;
    uint80 public latestId;
    mapping(uint80 => Round) private rounds;

    event RoundMirrored(uint80 indexed roundId, int256 answer, uint256 updatedAt);

    constructor(address source_) {
        relayer = msg.sender;
        source = source_;
    }

    /// @dev No storage, so the runtime code can be placed at another address on a local chain.
    function description() external pure override returns (string memory) { return "Replay of a Coinbase tokenized-stock NAV feed"; }

    function decimals() external pure override returns (uint8) { return 8; }

    function push(uint80 roundId, int256 answer, uint64 startedAt, uint64 updatedAt) external {
        require(msg.sender == relayer, "ReplayFeed: relayer only");
        require(roundId > latestId, "ReplayFeed: round must increase");
        require(updatedAt >= rounds[latestId].updatedAt, "ReplayFeed: time must increase");
        rounds[roundId] = Round(answer, startedAt, updatedAt);
        latestId = roundId;
        emit RoundMirrored(roundId, answer, updatedAt);
    }

    function getRoundData(uint80 roundId) public view override returns (uint80, int256, uint256, uint256, uint80) {
        Round memory r = rounds[roundId];
        require(r.updatedAt != 0, "No data present");
        return (roundId, r.answer, r.startedAt, r.updatedAt, roundId);
    }

    function latestRoundData() external view override returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData(latestId);
    }
}
