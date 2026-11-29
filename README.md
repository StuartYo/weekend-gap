# Weekend Gap

**Stock feeds on Base go silent all weekend. Take a side on their first print, settled by the feed itself.**

Built for Base Stocks Maxxing Season, **Programmable Stock Markets** track. Prototype: local replay of Base, test token only (tUSD has no value), no real stocks bought or sold.

![Weekend Gap, Saturday: markets open while the feeds are frozen](docs/screen-open.png)

![Sunday night: the feed woke up and every market settled itself](docs/screen-settled.png)

Demo video: linked in the submission post on X.

## The problem

Coinbase tokenized stocks trade on Base 24/7, but the Chainlink NAV feeds that price them follow the US equity week. From Friday's last print to Sunday 8 pm ET each feed holds its last value. For the weekend of 20–23 Nov 2026 that was **48 to 52 hours of silence** for each of NVDA, AAPL, TSLA, MSFT, AMZN, GOOGL, META and COIN. Base's own docs say never to settle against a frozen feed, so most stock apps simply stop and wait.

That silence is also a question everyone has on Sunday night: where will the stock wake up?

## What Weekend Gap does

- A **market opens only while the feed is frozen** (no print for 6 hours). Its reference is Friday's last round, read onchain.
- People take **Down / Flat / Up**: the first print after the weekend lands 1% or more below Friday, within ±1%, or 1% or more above. Parimutuel pools, no fee.
- Positions close Sunday 23:00 UTC. **Anyone can settle** by pointing the contract at the first feed round printed after close. The contract checks it onchain:
  - that round was printed at or after close,
  - the round before it was printed before close,
  - and the round before it is exactly Friday's reference round. If the feed printed while positions were open, the market refunds everyone.
- No winners, or no print within 3 days: full refunds.

Nobody chooses the outcome. Two consecutive rounds of the feed do.

## How it works

| Piece | What it is |
|---|---|
| `contracts/GapMarket.sol` | Markets, positions, settlement from `getRoundData`, refunds, claims |
| `contracts/ReplayFeed.sol` | Chainlink V3-compatible mirror for chains without the Coinbase feeds (local, Base Sepolia). Rounds keep their **original mainnet round ids, values and timestamps**, so each one can be checked against the mainnet proxy. On Base mainnet, GapMarket reads the real proxy directly. |
| `contracts/TestUSD.sol` | Play-money token with a public faucet |
| `scripts/fetch-rounds.mjs` | Reads real rounds from the Base mainnet feeds (public RPC, read-only) |
| `scripts/deploy-local.js` | Local chain that starts on Saturday 21 Nov 2026 and opens 8 markets from Friday's real prints |
| `web/` | The app (Vite + viem). The left column also reads the **live** mainnet feeds and shows how long each has been silent right now. |

Feeds used (Base mainnet proxies, from Chainlink's Base feed directory): NVDA `0x0468…8513`, AAPL `0x787f…F988`, TSLA `0xFaf8…DCb4`, MSFT `0xeB10…b18c`, AMZN `0x06A8…B295`, GOOGL `0x5bF4…34F2`, META `0x6526…b27D`, COIN `0x408e…8aa7`. Full addresses in `scripts/feeds.mjs`.

## Run it

Requires Node 20+.

```bash
npm install
npm test          # 6 contract tests
npm run demo      # local chain + deploy + app on http://127.0.0.1:5173
```

No wallet or key needed: the local chain's unlocked demo account signs for you.

### Judge walkthrough (about 1 minute)

1. Open http://127.0.0.1:5173. It is Saturday morning on the local chain and every feed is frozen.
2. Pick **Down, Flat or Up** on NVDA and press **Take … with 25 tUSD**. The position and its transaction appear on the right.
3. Press **Skip to Sunday-night wake-up**. The relayer mirrors the real first prints from 23 Nov 2026, and each market settles itself. NVDA: $129.82 → $133.46, +2.79%, **Up** wins.
4. Claim if you won. **Reset demo** rewinds to Saturday.

## Validation

- `npm test`: opening while the feed still prints is refused; pro-rata payouts; wrong settlement rounds rejected; positions close on time; refunds on an early print, on no winners, and on no settlement in 3 days.
- Replay data in `web/src/data/weekend.json` comes from `getRoundData` on the mainnet proxies; anyone can re-run `npm run fetch-rounds`.

## Limitations

- Prototype on a local replay chain. `scripts/sepolia.js` deploys to Base Sepolia and relays mainnet rounds; it needs a funded testnet deployer key in `DEPLOYER_KEY` and has not been run yet.
- Pools in the demo include 8 simulated wallets, labelled in the app.
- The ±1% band and Sunday 23:00 UTC close are fixed for the demo; a feed paused for a corporate action over a weekend refunds after 3 days.
- Rounding: payouts round down to the token's 6 decimals.
- Not available to US persons as a trading product. Test tokens only. Not investment advice. Nothing here gives rights in any company.

## License

MIT
