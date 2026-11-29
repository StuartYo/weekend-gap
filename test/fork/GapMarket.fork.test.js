// Base mainnet fork test (read-only, public RPC): runs GapMarket's settlement checks against the real
// Coinbase tokenized-stock Chainlink proxies, for the weekend of 20-23 Nov 2026.
// Run: npm run test:fork
import hre from 'hardhat';
import { expect } from 'chai';
import { FEEDS } from '../../scripts/feeds.mjs';

const RPC = process.env.BASE_RPC || 'https://mainnet.base.org';
const CLOSE = BigInt(Date.parse('2026-11-22T23:00:00Z') / 1000);
const PHASE = 2n << 64n;
// ref = Friday evening's last round, settle = first round after the weekend (read from the proxies).
const CASES = [
  ['NVDA', 1624n, 279n, 2], ['AAPL', null, 73n, 1], ['TSLA', null, 226n, 2], ['MSFT', null, 105n, 2],
  ['AMZN', null, 128n, 2], ['GOOGL', null, 240n, 2], ['META', null, 146n, 2], ['COIN', null, 515n, 2],
];

describe('GapMarket on a Base mainnet fork (real proxies)', function () {
  this.timeout(300_000);
  let market; let weekend;

  before(async () => {
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}' });
    const blockNumber = Number((await r.json()).result) - 20;
    await hre.network.provider.request({ method: 'hardhat_reset', params: [{ forking: { jsonRpcUrl: RPC, blockNumber } }] });
    weekend = JSON.parse((await import('node:fs')).readFileSync('web/src/data/weekend.json', 'utf8'));
    const token = await hre.viem.deployContract('TestUSD');
    market = await hre.viem.deployContract('GapMarket', [token.address, Object.values(FEEDS)]);
  });
  after(async () => { await hre.network.provider.request({ method: 'hardhat_reset', params: [] }); });

  for (const [i, [ticker, refIdx, bps, side]] of CASES.entries()) {
    it(`${ticker}: first print after the weekend moved ${bps} bps`, async () => {
      const w = weekend.markets.find((m) => m.ticker === ticker);
      const ref = BigInt(w.ref.roundId); const settle = BigInt(w.settle.roundId);
      if (refIdx !== null) expect(ref).to.equal(PHASE + refIdx);
      expect(settle).to.equal(ref + 1n);
      const [check, outcome, move, answer] = await market.read.previewSettle([i, ref, CLOSE, 100, settle]);
      expect(check).to.equal(0);
      expect(move).to.equal(bps);
      expect(outcome).to.equal(side);
      expect(answer).to.equal(BigInt(w.settle.answer));
      // The round before close is not accepted as the settlement round.
      let reverted = false;
      try { await market.read.previewSettle([i, ref, CLOSE, 100, ref]); } catch { reverted = true; }
      expect(reverted).to.equal(true);
    });
  }

  it('opens a market on the real NVDA proxy while it is frozen, if it is frozen right now', async function () {
    const pub = await hre.viem.getPublicClient();
    const t = (await pub.getBlock()).timestamp;
    const [, , , updatedAt] = await pub.readContract({ address: FEEDS.NVDA, abi: [{ type: 'function', name: 'latestRoundData', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint80' }, { type: 'int256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint80' }] }], functionName: 'latestRoundData' });
    if (t < updatedAt + 6n * 3600n) this.skip();
    await market.write.createMarket([0, t + 3600n, 100]);
    const m = await market.read.getMarket([0n]);
    expect(m.feed.toLowerCase()).to.equal(FEEDS.NVDA.toLowerCase());
  });
});
