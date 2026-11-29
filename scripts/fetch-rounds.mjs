// Reads real Chainlink NAV feed rounds for Coinbase tokenized stocks on Base mainnet
// (public RPC, read-only) and writes web/src/data/weekend.json.
// Usage: node scripts/fetch-rounds.mjs [closeUTC]  (a moment inside the weekend freeze, default Sat 2026-11-21 12:00 UTC)
import { writeFileSync, mkdirSync } from 'node:fs';

const RPC = process.env.BASE_RPC || 'https://mainnet.base.org';
// Proxy addresses from Chainlink's Base mainnet feed directory ("Coinbase <TICKER>", us_equities_24/5).
export const FEEDS = {
  NVDA: '0x04689a41629776563E6822F76f2e57D148d28513',
  AAPL: '0x787f13dEa48Db0897CbCDD985de77809D837F988',
  TSLA: '0xFaf869185383a24F8cb00e27BdA6b63B9905DCb4',
  MSFT: '0xeB10A6c9aa7E537aEd766C08c35Dae35B321b18c',
  AMZN: '0x06A8E4b3aBB3B7543d8396FB2B763d22820cB295',
  GOOGL: '0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2',
  META: '0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D',
  COIN: '0x408e44f504A7371a345F03a73dDC96A4b48e8aa7',
};

async function call(to, data) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] }) });
    const j = await r.json();
    if (!j.error) return j.result;
    if (i === 3) throw new Error(JSON.stringify(j.error));
    await new Promise((s) => setTimeout(s, 500 * (i + 1)));
  }
}
const words = (h) => { h = h.slice(2); const w = []; for (let i = 0; i < h.length; i += 64) w.push(BigInt('0x' + h.slice(i, i + 64))); return w; };
async function round(feed, id) {
  const [rid, answer, , updatedAt] = words(await call(feed, '0x9a6fc8f5' + id.toString(16).padStart(64, '0')));
  return { roundId: rid, answer, updatedAt: Number(updatedAt) };
}
async function latest(feed) {
  const [rid, answer, , updatedAt] = words(await call(feed, '0xfeaf968c'));
  return { roundId: rid, answer, updatedAt: Number(updatedAt) };
}
// First round (within the current phase) with updatedAt >= t.
async function firstAtOrAfter(feed, latestRound, t) {
  const phase = latestRound.roundId >> 64n;
  let lo = 1n, hi = latestRound.roundId & ((1n << 64n) - 1n);
  if (latestRound.updatedAt < t) return null;
  while (lo < hi) {
    const mid = (lo + hi) / 2n;
    const r = await round(feed, (phase << 64n) | mid);
    if (r.updatedAt >= t) hi = mid; else lo = mid + 1n;
  }
  return round(feed, (phase << 64n) | lo);
}


const lockIso = process.argv[2] || '2026-11-21T12:00:00Z';
const lock = Date.parse(lockIso) / 1000;
const out = { source: 'Chainlink NAV feeds (Coinbase tokenized stocks), Base mainnet, read via ' + RPC,
  fetchedAt: new Date().toISOString(), lock, markets: [], live: [] };
for (const [ticker, feed] of Object.entries(FEEDS)) {
  const L = await latest(feed);
  const settle = await firstAtOrAfter(feed, L, lock);
  if (!settle) { console.log(ticker, 'no print after lock yet'); continue; }
  const prev = await round(feed, settle.roundId - 1n);
  const s = (r) => ({ roundId: r.roundId.toString(), answer: r.answer.toString(), updatedAt: r.updatedAt });
  out.markets.push({ ticker, feed, ref: s(prev), settle: s(settle) });
  out.live.push({ ticker, feed, latest: s(L) });
  const pct = (Number(settle.answer) / Number(prev.answer) - 1) * 100;
  console.log(ticker.padEnd(6), new Date(prev.updatedAt * 1000).toISOString(), (Number(prev.answer) / 1e8).toFixed(2), '->',
    new Date(settle.updatedAt * 1000).toISOString(), (Number(settle.answer) / 1e8).toFixed(2), pct.toFixed(2) + '%');
}
mkdirSync('web/src/data', { recursive: true });
writeFileSync('web/src/data/weekend.json', JSON.stringify(out, null, 2));
