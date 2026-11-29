// Deploys the replay demo to a local Hardhat node that starts on Saturday 21 Nov 2026.
// Real data: Friday's last NAV print for each stock (web/src/data/weekend.json, read from Base mainnet).
import hre from 'hardhat';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseUnits, maxUint256 } from 'viem';

const weekend = JSON.parse(readFileSync('web/src/data/weekend.json', 'utf8'));
const CLOSE = Math.floor(Date.parse('2026-11-22T23:00:00Z') / 1000); // Sunday 23:00 UTC, before the feeds wake
const BAND_BPS = 100;

// Simulated demo wallets, so pools are not empty. Deterministic; labelled "simulated" in the UI.
const SEED = {
  NVDA: [[2, 0, 40], [3, 2, 55], [4, 1, 25], [5, 2, 30], [6, 0, 35]],
  AAPL: [[2, 1, 45], [3, 0, 20], [7, 2, 25]],
  TSLA: [[4, 0, 60], [5, 2, 45], [8, 1, 15]],
  MSFT: [[6, 1, 30], [7, 2, 20], [9, 0, 10]],
  AMZN: [[2, 2, 25], [8, 1, 25], [9, 0, 20]],
  GOOGL: [[3, 1, 35], [6, 2, 20], [7, 0, 15]],
  META: [[4, 2, 30], [5, 1, 30], [9, 0, 25]],
  COIN: [[2, 0, 50], [8, 2, 40], [3, 1, 10]],
};

const wallets = await hre.viem.getWalletClients();
const pub = await hre.viem.getPublicClient();
const [relayer, user] = wallets;
const token = await hre.viem.deployContract('TestUSD');

// Put a replay feed's code at each real Base mainnet proxy address, so the market below is built with
// exactly the eight addresses it would use on mainnet. The relayer copies real mainnet rounds into them.
const TICKERS = ['NVDA', 'AAPL', 'TSLA', 'MSFT', 'AMZN', 'GOOGL', 'META', 'COIN'];
const byTicker = Object.fromEntries(weekend.markets.map((m) => [m.ticker, m]));
const feeds = {};
for (const [i, tk] of TICKERS.entries()) {
  const m = byTicker[tk];
  const tmp = await hre.viem.deployContract('ReplayFeed', [m.feed]);
  await hre.network.provider.send('hardhat_setCode', [m.feed, await pub.getCode({ address: tmp.address })]);
  const feed = await hre.viem.getContractAt('ReplayFeed', m.feed);
  await feed.write.push([BigInt(m.ref.roundId), BigInt(m.ref.answer), BigInt(m.ref.updatedAt), BigInt(m.ref.updatedAt)]);
  feeds[tk] = { id: i, index: i, replay: m.feed, mainnet: m.feed };
}
const market = await hre.viem.deployContract('GapMarket', [token.address, TICKERS.map((tk) => byTicker[tk].feed)]);
for (const i of TICKERS.keys()) await market.write.createMarket([i, BigInt(CLOSE), BAND_BPS]);

const approved = new Set();
for (const [ticker, rows] of Object.entries(SEED)) {
  const id = BigInt(feeds[ticker].id);
  for (const [w, side, amt] of rows) {
    const acct = wallets[w].account;
    if (!approved.has(w)) {
      await token.write.faucet({ account: acct });
      await token.write.approve([market.address, maxUint256], { account: acct });
      approved.add(w);
    }
    await market.write.take([id, side, parseUnits(String(amt), 6)], { account: acct });
  }
}
await token.write.faucet({ account: user.account });

const artifacts = Object.fromEntries(['TestUSD', 'GapMarket', 'ReplayFeed'].map((n) => [n, JSON.parse(readFileSync(`artifacts/contracts/${n}.sol/${n}.json`, 'utf8')).abi]));
writeFileSync('web/src/data/abi.json', JSON.stringify(artifacts));
const snapshot = await hre.network.provider.send('evm_snapshot', []);
const block = await pub.getBlock();
writeFileSync('web/src/data/deployment.json', JSON.stringify({
  chainId: 31337, rpc: 'http://127.0.0.1:8545', token: token.address, market: market.address,
  relayer: relayer.account.address, user: user.account.address,
  simulated: [...approved].map((w) => wallets[w].account.address),
  closeTime: CLOSE, bandBps: BAND_BPS, feeds, snapshot, deployedAtChainTime: Number(block.timestamp),
}, null, 2));
console.log('deployed', { token: token.address, market: market.address, markets: weekend.markets.length, snapshot });
