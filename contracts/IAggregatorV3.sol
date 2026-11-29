// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Standard Chainlink V3 aggregator interface, as implemented by the Coinbase tokenized-stock NAV feeds on Base.
interface IAggregatorV3 {
    function decimals() external view returns (uint8);
    function description() external view returns (string memory);
    function getRoundData(uint80 roundId)
        external view returns (uint80 roundId_, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
    function latestRoundData()
        external view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}
