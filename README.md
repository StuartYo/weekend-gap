# Weekend Gap

**Stock feeds on Base go silent all weekend. Take a side on their first print after the weekend.**

Built for Base Stocks Maxxing Season, **Programmable Stock Markets** track. Prototype on a local replay of Base: test token only (tUSD has no value), no real stocks bought or sold. Live on Base Sepolia since 12 Dec 2026: https://stuartyo.github.io/weekend-gap/ (test token only).

**Base Sepolia (chain 84532)**

| Contract | Address |
|---|---|
| GapMarket | [`0x5cbbe568de1e1d06e1a8c53641842b7c1a6c0c13`](https://sepolia.basescan.org/address/0x5cbbe568de1e1d06e1a8c53641842b7c1a6c0c13) |
| TestUSD (tUSD, no value) | [`0xb65d326e03b0a77409bafce1660c5ee2e116bf7b`](https://sepolia.basescan.org/address/0xb65d326e03b0a77409bafce1660c5ee2e116bf7b) |

Eight ReplayFeed contracts (NVDA, AAPL, TSLA, MSFT, AMZN, GOOGL, META, COIN) mirror the Base mainnet Coinbase/Chainlink proxies round by round; addresses are in `web/src/data/sepolia.json`. Transactions carry the Base Builder Code `bc_qff3sfrq` (ERC-8021 suffix).

![Saturday: markets open while the feeds are frozen](docs/screen-open.png)

![Sunday night: the feed woke up and every market settled](docs/screen-settled.png)

Demo video: linked in the submission post on X.

## The problem

Coinbase tokenized stocks trade on Base 24/7, but the Chainlink NAV feeds that price them follow the US equity week. From Friday evening's last print to Sunday 8 pm ET each feed holds its last value. For the weekend of 20–23 Nov 2026 that was **48 to 52 hours of silence** for each of NVDA, AAPL, TSLA, MSFT, AMZN, GOOGL, META and COIN. Base's own docs say never to settle against a frozen feed, so most stock apps simply stop and wait.

That silence is also a question everyone has on Sunday night: where will the stock wake up?

## What Weekend Gap does

- The market contract is built with **eight fixed feeds** (constructor, immutable, no setter, no owner): the Coinbase tokenized-stock Chainlink proxies for NVDA, AAPL, TSLA, MSFT, AMZN, GOOGL, META, COIN. A market names a feed by index; tickers come from the contract, not from users.
- A market **opens only while its feed is frozen** (no print for 6 hours). Its reference is Friday evening's last round, read onchain.
- People take **Down / Flat / Up**: the first print after the weekend lands 1% or more below the reference, within ±1%, or 1% or more above. Parimutuel pools, no fee. Positions stop as soon as the feed prints again.
- Positions close Sunday 23:00 UTC. **Anyone can settle** by pointing the contract at the first feed round printed after close. The contract checks onchain that:
  - that round was printed at or after close,
  - the round before it was printed before close,
  - the round before it is exactly the reference round (otherwise the feed printed while positions were open, and everyone is refunded).
- No winners, a new feed phase, or no settlement within 3 days: full refunds.

**Who decides the result.** On Base mainnet the contract reads only the official Coinbase/Chainlink proxies, so the result is whatever those two rounds say. In this demo the chain is local: a relayer copies the real mainnet rounds (same round ids, values and timestamps) into replay code placed at the same proxy addresses. Every copied round can be compared with the mainnet proxy on Basescan.

## How it works

| Piece | What it is |
|---|---|
| `contracts/GapMarket.sol` | Fixed feeds, markets, positions, settlement from `getRoundData`, refunds, claims, `previewSettle` for any round |
| `contracts/ReplayFeed.sol` | Chainlink V3-compatible mirror for chains without the Coinbase feeds (local, Base Sepolia). Only the relayer can push; round ids must increase. |
| `contracts/TestUSD.sol` | Play-money token with a public faucet |
| `scripts/feeds.mjs` | The eight Base mainnet proxy addresses (Chainlink's Base feed directory, "Coinbase TICKER", us_equities_24/5) |
| `scripts/fetch-rounds.mjs` | Reads real rounds from those proxies (public RPC, read-only) |
| `scripts/deploy-local.js` | Local chain starting Saturday 21 Nov 2026: replay code at the real proxy addresses, 8 markets from Friday's real rounds |
| `scripts/sepolia.js` | Base Sepolia deploy + relayer that copies every mainnet round in order. Deployed 12 Dec 2026; markets for the 12–13 Dec weekend are open. |
| `web/` | The app (Vite + viem). The left column also reads the **live** mainnet feeds and shows how long each has been silent this weekend. |

## Run it

Requires Node 20+.

```bash
npm install
npm test            # 22 contract tests
npm run test:fork   # Base mainnet fork, read-only: settlement checks against the real proxies
npm run demo        # local chain + deploy + app on http://127.0.0.1:5173
```

No wallet or key needed: the local chain's unlocked demo account signs. `npm run demo` stops if port 8545 or 5173 is already in use.

### Judge walkthrough (about 1 minute)

1. Open http://127.0.0.1:5173. It is Saturday morning on the local chain and every feed is frozen.
2. Pick **Down, Flat or Up** on NVDA and press **Take … with 25 tUSD**. The position and its transaction appear on the right.
3. Press **Skip to Sunday-night wake-up**. The relayer copies the real first prints of 23 Nov 2026 from mainnet and each market is settled. NVDA: $129.82 → $133.46, +2.80% (279 bps), **Up**.
4. Claim if you won. **Reset demo** rewinds to Saturday.

## Validation

- `npm test` (22): fixed feeds and no way to open a market on another feed; opening only when frozen; close-time and band limits; positions at close − 1 s but not at close, and none after the feed prints; ±100 / ±99 bps boundaries; Down, Flat and Up settlement; non-positive answer, new feed phase, early print, no winners and expiry all refund; settling early, twice, after a void, or with the wrong round is rejected; total payouts never exceed the pool.
- `npm run test:fork`: on a Base mainnet fork, the real ref/settle rounds of all eight feeds give 279, 73, 226, 105, 128, 240, 146 and 515 bps (NVDA, AAPL, TSLA, MSFT, AMZN, GOOGL, META, COIN), and a round from before close is rejected.
- Replay data in `web/src/data/weekend.json` comes from `getRoundData` on the mainnet proxies; re-run `npm run fetch-rounds` to check it.

## Limitations

- Prototype on a local replay chain; no public deployment yet.
- Pools in the demo include 8 simulated wallets, labelled in the app.
- The last hours before close carry information (tokenized stocks trade 24/7 on DEXs; futures reopen Sunday evening). The fixed Sunday 23:00 UTC close does not remove that edge.
- After the 3-day window anyone, including a losing side, can call `voidExpired`; anyone can settle before that.
- `moveBps` is truncated toward zero; the app shows the move rounded to 0.01%. Payouts round down to 6 decimals and the dust stays in the contract.
- The token interface assumes `transfer` returns `bool`.
- Not available to US persons as a trading product. Test tokens only. Not investment advice. Nothing here gives rights in any company.

## License

MIT
