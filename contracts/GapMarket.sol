// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAggregatorV3} from "./IAggregatorV3.sol";

interface IERC20Like {
    function transferFrom(address from, address to, uint256 value) external returns (bool);
    function transfer(address to, uint256 value) external returns (bool);
}

/// @title GapMarket
/// @notice Weekend gap markets for tokenized stocks on Base.
///         Coinbase's Chainlink NAV feeds stop printing when the US market closes on Friday evening and
///         wake up on Sunday night. A market opens while the feed is frozen, takes positions on where the
///         first print after the weekend lands relative to Friday evening's last print (DOWN / FLAT / UP),
///         and settles from two consecutive rounds of that feed.
/// @dev    The eight feeds are fixed in the constructor (immutable, no setter, no owner). On Base mainnet
///         they are the Coinbase tokenized-stock Chainlink proxies; on a replay chain they are mirrors of
///         those proxies. Parimutuel, no fee. Anyone can open, settle or void a market.
contract GapMarket {
    enum Side { DOWN, FLAT, UP }
    enum State { OPEN, SETTLED, VOID }
    enum Check { OK, EARLY_PRINT, BAD_ANSWER, NEW_PHASE }

    struct Market {
        IAggregatorV3 feed;
        uint8 feedIndex;
        uint80 refRoundId;      // Friday evening's last print, frozen when the market was created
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
        int256 moveBps;         // truncated toward zero
        uint256[3] pool;
    }

    uint64 public constant MIN_FROZEN = 6 hours;     // feed must be silent this long before a market can open
    uint64 public constant MAX_OPEN = 3 days;        // close time at most this far ahead
    uint64 public constant SETTLE_WINDOW = 3 days;
    uint8 public constant FEED_COUNT = 8;

    IERC20Like public immutable token;
    address private immutable f0; address private immutable f1; address private immutable f2; address private immutable f3;
    address private immutable f4; address private immutable f5; address private immutable f6; address private immutable f7;

    Market[] private markets;
    mapping(uint256 => mapping(address => uint256[3])) private stakes;
    mapping(uint256 => mapping(address => bool)) public claimed;

    event MarketCreated(uint256 indexed id, uint8 feedIndex, address feed, uint80 refRoundId, int256 refAnswer, uint64 closeTime, uint16 bandBps);
    event PositionTaken(uint256 indexed id, address indexed who, Side side, uint256 amount);
    event Settled(uint256 indexed id, Side outcome, uint80 settleRoundId, int256 settleAnswer, int256 moveBps);
    event Voided(uint256 indexed id, string reason);
    event Claimed(uint256 indexed id, address indexed who, uint256 amount);

    /// @param feeds_ NVDA, AAPL, TSLA, MSFT, AMZN, GOOGL, META, COIN, in that order.
    constructor(IERC20Like token_, address[8] memory feeds_) {
        for (uint256 i = 0; i < 8; i++) require(feeds_[i] != address(0), "GapMarket: feed");
        token = token_;
        (f0, f1, f2, f3, f4, f5, f6, f7) = (feeds_[0], feeds_[1], feeds_[2], feeds_[3], feeds_[4], feeds_[5], feeds_[6], feeds_[7]);
    }

    function feedAt(uint8 i) public view returns (address) {
        require(i < FEED_COUNT, "GapMarket: unknown feed");
        if (i == 0) return f0; if (i == 1) return f1; if (i == 2) return f2; if (i == 3) return f3;
        if (i == 4) return f4; if (i == 5) return f5; if (i == 6) return f6; return f7;
    }

    function tickerAt(uint8 i) public pure returns (string memory) {
        require(i < FEED_COUNT, "GapMarket: unknown feed");
        if (i == 0) return "NVDA"; if (i == 1) return "AAPL"; if (i == 2) return "TSLA"; if (i == 3) return "MSFT";
        if (i == 4) return "AMZN"; if (i == 5) return "GOOGL"; if (i == 6) return "META"; return "COIN";
    }

    function createMarket(uint8 feedIndex, uint64 closeTime, uint16 bandBps) external returns (uint256 id) {
        IAggregatorV3 feed = IAggregatorV3(feedAt(feedIndex));
        (uint80 rid, int256 answer,, uint256 updatedAt,) = feed.latestRoundData();
        require(answer > 0, "GapMarket: bad reference");
        require(block.timestamp >= updatedAt + MIN_FROZEN, "GapMarket: feed is still printing; open markets only while it is frozen");
        require(closeTime > block.timestamp, "GapMarket: close time passed");
        require(closeTime <= block.timestamp + MAX_OPEN, "GapMarket: close time too far");
        require(bandBps > 0 && bandBps < 5000, "GapMarket: band");
        id = markets.length;
        Market storage m = markets.push();
        m.feed = feed;
        m.feedIndex = feedIndex;
        m.refRoundId = rid;
        m.refAnswer = answer;
        m.refUpdatedAt = uint64(updatedAt);
        m.closeTime = closeTime;
        m.voidAfter = closeTime + SETTLE_WINDOW;
        m.bandBps = bandBps;
        emit MarketCreated(id, feedIndex, address(feed), rid, answer, closeTime, bandBps);
    }

    function take(uint256 id, Side side, uint256 amount) external {
        Market storage m = markets[id];
        require(m.state == State.OPEN && block.timestamp < m.closeTime, "GapMarket: positions closed");
        (uint80 latest,,,,) = m.feed.latestRoundData();
        require(latest == m.refRoundId, "GapMarket: feed printed; positions closed");
        require(amount > 0, "GapMarket: amount");
        require(token.transferFrom(msg.sender, address(this), amount), "GapMarket: transfer");
        m.pool[uint8(side)] += amount;
        stakes[id][msg.sender][uint8(side)] += amount;
        emit PositionTaken(id, msg.sender, side, amount);
    }

    /// @notice The checks settle() runs, readable for any feed round. Reverts if `roundId` is not the
    ///         first round printed at or after `closeTime`.
    function previewSettle(uint8 feedIndex, uint80 refRoundId, uint64 closeTime, uint16 bandBps, uint80 roundId)
        external view returns (Check check, Side outcome, int256 moveBps, int256 answer, uint64 updatedAt)
    {
        IAggregatorV3 feed = IAggregatorV3(feedAt(feedIndex));
        (, int256 refAnswer,,,) = feed.getRoundData(refRoundId);
        return _check(feed, refRoundId, refAnswer, closeTime, bandBps, roundId);
    }

    /// @param roundId the first feed round printed at or after closeTime (found off-chain, verified here).
    function settle(uint256 id, uint80 roundId) external {
        Market storage m = markets[id];
        require(m.state == State.OPEN, "GapMarket: not open");
        require(block.timestamp >= m.closeTime, "GapMarket: still open");
        (Check c, Side outcome, int256 move, int256 answer, uint64 updatedAt) =
            _check(m.feed, m.refRoundId, m.refAnswer, m.closeTime, m.bandBps, roundId);
        if (c == Check.EARLY_PRINT) return _void(id, "feed printed while positions were open");
        if (c == Check.BAD_ANSWER) return _void(id, "bad settlement answer");
        if (c == Check.NEW_PHASE) return _void(id, "feed phase changed");
        m.settleRoundId = roundId;
        m.settleAnswer = answer;
        m.settleUpdatedAt = updatedAt;
        m.moveBps = move;
        m.outcome = outcome;
        if (m.pool[uint8(outcome)] == 0) return _void(id, "nobody took the winning side");
        m.state = State.SETTLED;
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

    function _check(IAggregatorV3 feed, uint80 refRoundId, int256 refAnswer, uint64 closeTime, uint16 bandBps, uint80 roundId)
        private view returns (Check, Side, int256, int256, uint64)
    {
        (, int256 answer,, uint256 updatedAt,) = feed.getRoundData(roundId);
        require(updatedAt >= closeTime, "GapMarket: round printed before close");
        // A new aggregator phase restarts round numbering at 1; the previous round cannot be checked.
        if (uint64(roundId) <= 1) return (Check.NEW_PHASE, Side.FLAT, 0, answer, uint64(updatedAt));
        (,,, uint256 prevUpdatedAt,) = feed.getRoundData(roundId - 1);
        require(prevUpdatedAt < closeTime, "GapMarket: not the first print after close");
        if (roundId - 1 != refRoundId) return (Check.EARLY_PRINT, Side.FLAT, 0, answer, uint64(updatedAt));
        if (answer <= 0) return (Check.BAD_ANSWER, Side.FLAT, 0, answer, uint64(updatedAt));
        int256 move = ((answer - refAnswer) * 10_000) / refAnswer;
        int256 band = int256(uint256(bandBps));
        Side outcome = move >= band ? Side.UP : (move <= -band ? Side.DOWN : Side.FLAT);
        return (Check.OK, outcome, move, answer, uint64(updatedAt));
    }

    function _void(uint256 id, string memory reason) private {
        markets[id].state = State.VOID;
        emit Voided(id, reason);
    }
}
