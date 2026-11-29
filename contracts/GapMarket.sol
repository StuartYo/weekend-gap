// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAggregatorV3} from "./IAggregatorV3.sol";

interface IERC20Like {
    function transferFrom(address from, address to, uint256 value) external returns (bool);
    function transfer(address to, uint256 value) external returns (bool);
}

/// @title GapMarket
/// @notice Weekend gap markets for tokenized stocks on Base.
///         Coinbase's Chainlink NAV feeds stop printing when the US market closes on Friday and wake up
///         on Sunday night. A market opens while the feed is frozen, takes positions on where the first
///         print after the weekend lands relative to Friday's last print (DOWN / FLAT / UP), and settles
///         itself from two consecutive feed rounds. Nobody picks the winner.
/// @dev    Parimutuel, no fee. Any address can create, settle or void a market.
contract GapMarket {
    enum Side { DOWN, FLAT, UP }
    enum State { OPEN, SETTLED, VOID }

    struct Market {
        IAggregatorV3 feed;
        string ticker;
        uint80 refRoundId;      // Friday's last print, frozen when the market was created
        int256 refAnswer;
        uint64 refUpdatedAt;
        uint64 closeTime;       // positions close; must be before the feed wakes up
        uint64 voidAfter;       // if nobody can settle by then, everyone is refunded
        uint16 bandBps;         // |move| below this is FLAT
        State state;
        Side outcome;
        uint80 settleRoundId;   // first print at or after closeTime
        int256 settleAnswer;
        uint64 settleUpdatedAt;
        int256 moveBps;
        uint256[3] pool;
    }

    uint64 public constant MIN_FROZEN = 6 hours;     // feed must be silent this long before a market can open
    uint64 public constant SETTLE_WINDOW = 3 days;

    IERC20Like public immutable token;
    Market[] private markets;
    mapping(uint256 => mapping(address => uint256[3])) private stakes;
    mapping(uint256 => mapping(address => bool)) public claimed;

    event MarketCreated(uint256 indexed id, string ticker, address feed, uint80 refRoundId, int256 refAnswer, uint64 closeTime, uint16 bandBps);
    event PositionTaken(uint256 indexed id, address indexed who, Side side, uint256 amount);
    event Settled(uint256 indexed id, Side outcome, uint80 settleRoundId, int256 settleAnswer, int256 moveBps);
    event Voided(uint256 indexed id, string reason);
    event Claimed(uint256 indexed id, address indexed who, uint256 amount);

    constructor(IERC20Like token_) { token = token_; }

    function createMarket(IAggregatorV3 feed, string calldata ticker, uint64 closeTime, uint16 bandBps) external returns (uint256 id) {
        (uint80 rid, int256 answer,, uint256 updatedAt,) = feed.latestRoundData();
        require(answer > 0, "GapMarket: bad reference");
        require(block.timestamp >= updatedAt + MIN_FROZEN, "GapMarket: feed is still printing; open markets only while it is frozen");
        require(closeTime > block.timestamp, "GapMarket: close time passed");
        require(bandBps > 0 && bandBps < 5000, "GapMarket: band");
        id = markets.length;
        Market storage m = markets.push();
        m.feed = feed;
        m.ticker = ticker;
        m.refRoundId = rid;
        m.refAnswer = answer;
        m.refUpdatedAt = uint64(updatedAt);
        m.closeTime = closeTime;
        m.voidAfter = closeTime + SETTLE_WINDOW;
        m.bandBps = bandBps;
        emit MarketCreated(id, ticker, address(feed), rid, answer, closeTime, bandBps);
    }

    function take(uint256 id, Side side, uint256 amount) external {
        Market storage m = markets[id];
        require(m.state == State.OPEN && block.timestamp < m.closeTime, "GapMarket: positions closed");
        require(amount > 0, "GapMarket: amount");
        require(token.transferFrom(msg.sender, address(this), amount), "GapMarket: transfer");
        m.pool[uint8(side)] += amount;
        stakes[id][msg.sender][uint8(side)] += amount;
        emit PositionTaken(id, msg.sender, side, amount);
    }

    /// @param roundId the first feed round printed at or after closeTime (found off-chain, verified here).
    function settle(uint256 id, uint80 roundId) external {
        Market storage m = markets[id];
        require(m.state == State.OPEN, "GapMarket: not open");
        require(block.timestamp >= m.closeTime, "GapMarket: still open");
        (, int256 answer,, uint256 updatedAt,) = m.feed.getRoundData(roundId);
        require(updatedAt >= m.closeTime, "GapMarket: round printed before close");
        (,,, uint256 prevUpdatedAt,) = m.feed.getRoundData(roundId - 1);
        require(prevUpdatedAt < m.closeTime, "GapMarket: not the first print after close");

        if (roundId - 1 != m.refRoundId) return _void(id, "feed printed while positions were open");
        if (answer <= 0) return _void(id, "bad settlement answer");

        int256 move = ((answer - m.refAnswer) * 10_000) / m.refAnswer;
        Side outcome = move >= int256(uint256(m.bandBps)) ? Side.UP : (move <= -int256(uint256(m.bandBps)) ? Side.DOWN : Side.FLAT);
        m.settleRoundId = roundId;
        m.settleAnswer = answer;
        m.settleUpdatedAt = uint64(updatedAt);
        m.moveBps = move;
        if (m.pool[uint8(outcome)] == 0) {
            m.outcome = outcome;
            return _void(id, "nobody took the winning side");
        }
        m.state = State.SETTLED;
        m.outcome = outcome;
        emit Settled(id, outcome, roundId, answer, move);
    }

    function voidExpired(uint256 id) external {
        Market storage m = markets[id];
        require(m.state == State.OPEN && block.timestamp > m.voidAfter, "GapMarket: not expired");
        _void(id, "no settlement within the window");
    }

    function claim(uint256 id) external returns (uint256 amount) {
        amount = claimable(id, msg.sender);
        require(amount > 0, "GapMarket: nothing to claim");
        claimed[id][msg.sender] = true;
        require(token.transfer(msg.sender, amount), "GapMarket: transfer");
        emit Claimed(id, msg.sender, amount);
    }

    function claimable(uint256 id, address who) public view returns (uint256) {
        Market storage m = markets[id];
        if (claimed[id][who]) return 0;
        uint256[3] storage s = stakes[id][who];
        if (m.state == State.VOID) return s[0] + s[1] + s[2];
        if (m.state != State.SETTLED) return 0;
        uint256 w = s[uint8(m.outcome)];
        if (w == 0) return 0;
        return (w * (m.pool[0] + m.pool[1] + m.pool[2])) / m.pool[uint8(m.outcome)];
    }

    function marketCount() external view returns (uint256) { return markets.length; }
    function getMarket(uint256 id) external view returns (Market memory) { return markets[id]; }
    function stakesOf(uint256 id, address who) external view returns (uint256[3] memory) { return stakes[id][who]; }

    function _void(uint256 id, string memory reason) private {
        markets[id].state = State.VOID;
        emit Voided(id, reason);
    }
}
