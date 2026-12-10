import { createPublicClient, createWalletClient, http, formatUnits, parseUnits, maxUint256, decodeEventLog } from 'viem';
import { base } from 'viem/chains';
import dep from './data/deployment.json';
import abi from './data/abi.json';
import weekend from './data/weekend.json';

const SIDES = ['Down', 'Flat', 'Up'];
const SIDE_KEY = ['DOWN', 'FLAT', 'UP'];
const STATE = ['OPEN', 'SETTLED', 'VOID'];
const local = { id: dep.chainId, name: 'Local replay of Base', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [dep.rpc] } } };
const pub = createPublicClient({ chain: local, transport: http(dep.rpc) });
const wallet = createWalletClient({ chain: local, transport: http(dep.rpc) });
const mainnet = createPublicClient({ chain: base, transport: http('https://mainnet.base.org') });
const tickers = Object.keys(dep.feeds);
const TICKERS = ['NVDA', 'AAPL', 'TSLA', 'MSFT', 'AMZN', 'GOOGL', 'META', 'COIN']; // GapMarket.tickerAt order
const WHITELIST = new Set(Object.values(dep.feeds).map((f) => f.replay.toLowerCase()));
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const wake = Object.fromEntries(weekend.markets.map((m) => [m.ticker, m.settle]));

const S = {
  markets: [], stakes: {}, claimable: {}, balance: 0n, allowance: 0n,
  sel: Number(localStorage.getItem('wg.sel') ?? 0), side: null, amount: '25',
  offset: 0, log: [], busy: '', err: '', live: [],
};
const $ = (id) => document.getElementById(id);
const usd = (v, d = 2) => Number(formatUnits(v, 6)).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const px = (a) => '$' + (Number(a) / 1e8).toFixed(2);
const movePct = (m) => { const v = (Number(m.settleAnswer) / Number(m.refAnswer) - 1) * 100; return (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2) + '%'; };
const pct = (bps) => (Number(bps) >= 0 ? '+' : '−') + (Math.abs(Number(bps)) / 100).toFixed(2) + '%';
const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);
const roundLabel = (rid) => { const r = BigInt(rid); return `phase ${r >> 64n} · #${(r & ((1n << 64n) - 1n)).toString()}`; };
const fmtTime = (t, withDay = true) => {
  const d = new Date(Number(t) * 1000);
  const day = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const hm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  return withDay ? `${day} ${hm} UTC` : `${hm} UTC`;
};
const dur = (s) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h >= 1 ? `${h} h ${String(m).padStart(2, '0')} m` : `${m} m`; };
const chainNow = () => Date.now() / 1000 + S.offset;
const rpc = (method, params = []) => pub.request({ method, params });
const read = (address, contract, functionName, args = []) => pub.readContract({ address, abi: abi[contract], functionName, args });
async function send(address, contract, functionName, args, account = dep.user) {
  const hash = await wallet.writeContract({ address, abi: abi[contract], functionName, args, account, chain: local });
  const rcpt = await pub.waitForTransactionReceipt({ hash });
  if (rcpt.status !== 'success') throw new Error('Transaction reverted');
  for (const lg of rcpt.logs) {
    for (const name of ['GapMarket', 'ReplayFeed']) {
      try { const ev = decodeEventLog({ abi: abi[name], data: lg.data, topics: lg.topics }); S.log.unshift({ ev, hash, block: Number(rcpt.blockNumber), by: account, addr: lg.address.toLowerCase() }); break; } catch {}
    }
  }
  return rcpt;
}

async function syncClock() {
  await rpc('evm_mine');
  const b = await pub.getBlock();
  S.offset = Number(b.timestamp) - Date.now() / 1000;
}

async function load() {
  const n = Number(await read(dep.market, 'GapMarket', 'marketCount'));
  const ids = [...Array(n).keys()];
  const [ms, st, cl, bal, allw] = await Promise.all([
    Promise.all(ids.map((i) => read(dep.market, 'GapMarket', 'getMarket', [BigInt(i)]))),
    Promise.all(ids.map((i) => read(dep.market, 'GapMarket', 'stakesOf', [BigInt(i), dep.user]))),
    Promise.all(ids.map((i) => read(dep.market, 'GapMarket', 'claimable', [BigInt(i), dep.user]))),
    read(dep.token, 'TestUSD', 'balanceOf', [dep.user]),
    read(dep.token, 'TestUSD', 'allowance', [dep.user, dep.market]),
  ]);
  // Only markets on the eight fixed feeds; the ticker comes from our own table, never from chain strings.
  S.markets = []; S.ids = [];
  ids.forEach((i) => {
    const m = ms[i];
    if (!WHITELIST.has(m.feed.toLowerCase()) || m.feedIndex >= TICKERS.length) return;
    const k = S.markets.length;
    S.markets.push({ ...m, ticker: TICKERS[m.feedIndex] }); S.ids.push(i);
    S.stakes[k] = st[i]; S.claimable[k] = cl[i];
  });
  S.balance = bal; S.allowance = allw;
  if (S.sel >= n) S.sel = 0;
}

function toast(msg, err = false) {
  const t = $('toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), err ? 6000 : 2600);
}
function plain(e) {
  const m = String(e?.shortMessage || e?.message || e);
  if (m.includes('fetch') || m.includes('HTTP request failed')) return 'The local chain is not reachable. Start it with "npm run demo", then reload.';
  const r = m.match(/reverted with reason string '([^']+)'/) || m.match(/reason:\s*(.+)/);
  if (r && r[1].includes('still open')) return 'Blocked by the contract: positions are still open, nobody can settle before close.';
  if (r) return r[1].replace('GapMarket: ', '').replace(/^./, (c) => c.toUpperCase());
  if (m.includes('tUSD: balance')) return 'Not enough tUSD. Use the faucet to get 1,000 test tUSD.';
  return m.split('\n')[0];
}

/* ---------- render ---------- */
function total(m) { return m.pool[0] + m.pool[1] + m.pool[2]; }
function status(m) {
  if (m.state === 1) return `<span class="res ${SIDE_KEY[m.outcome]}">${SIDES[m.outcome]} ${movePct(m)}</span>`;
  if (m.state === 2) return '<span class="res VOID">Refunded</span>';
  return null;
}
function renderRows() {
  $('rows').innerHTML = S.markets.map((m, i) => {
    const t = total(m); const w = (k) => (t ? (Number(m.pool[k]) / Number(t)) * 100 : 0);
    const st = status(m);
    return `<tr class="pick ${i === S.sel ? 'sel' : ''}" data-i="${i}" tabindex="0" aria-selected="${i === S.sel}">
      <td class="tk">${m.ticker}</td><td class="num">${px(m.refAnswer)}</td><td class="num">${usd(t, 0)}</td>
      <td>${st || `<div class="split" title="Down ${w(0).toFixed(0)}% · Flat ${w(1).toFixed(0)}% · Up ${w(2).toFixed(0)}%"><i class="d" style="width:${w(0)}%"></i><i class="f" style="width:${w(1)}%"></i><i class="u" style="width:${w(2)}%"></i></div>`}</td></tr>`;
  }).join('');
  $('close-note').textContent = `Positions close ${fmtTime(dep.closeTime)}`;
}
function renderClock() {
  const now = chainNow();
  const awake = S.markets.some((m) => m.state !== 0) || now >= Math.min(...Object.values(wake).map((w) => w.updatedAt));
  $('clock').innerHTML = `<span>Local replay of Base</span><span class="when">${fmtTime(now)}</span>` +
    (awake ? '<span class="chip awake">Feeds awake</span>' : '<span class="chip frozen">Feeds frozen since Friday</span>');
  const sk = $('skip'); const settled = S.markets.length && S.markets.every((m) => m.state !== 0);
  sk.disabled = !!settled; sk.textContent = settled ? 'All markets settled' : 'Skip to Sunday-night wake-up';
  const m = S.markets[S.sel];
  const sil = document.getElementById('silence-text');
  if (m && sil && m.state === 0) {
    const span = Math.max(1, wake[m.ticker].updatedAt - Number(m.refUpdatedAt));
    sil.textContent = `Feed silent ${dur(now - Number(m.refUpdatedAt))}. Positions close in ${dur(dep.closeTime - now)}.`;
    const dot = document.getElementById('silence-dot'); if (dot) dot.style.left = Math.min(100, ((now - Number(m.refUpdatedAt)) / span) * 100) + '%';
  }
}

function renderTrade() {
  const m = S.markets[S.sel]; if (!m) return;
  const i = S.sel; const t = total(m); const amt = safeAmt();
  const st = S.stakes[i] || [0n, 0n, 0n]; const mine = st[0] + st[1] + st[2];
  const band = Number(m.bandBps) / 100;
  const lo = (Number(m.refAnswer) * (1 - band / 100)) / 1e8, hi = (Number(m.refAnswer) * (1 + band / 100)) / 1e8;
  const ranges = [`${band.toFixed(2)}% or more down`, `within ±${band.toFixed(2)}%`, `${band.toFixed(2)}% or more up`];
  const bounds = [`at or below $${lo.toFixed(2)}`, `$${lo.toFixed(2)} to $${hi.toFixed(2)}`, `at or above $${hi.toFixed(2)}`];
  const open = m.state === 0 && chainNow() < dep.closeTime;
  const mult = (k) => { const a = amt > 0n ? amt : parseUnits('1', 6); const p = m.pool[k] + a; return Number(t + a) / Number(p); };
  let body;
  if (m.state === 0) {
    const label = S.side === null ? 'Pick Down, Flat or Up' : `Take ${SIDES[S.side]} with ${usd(amt, 0)} tUSD`;
    body = `
      <div class="silence"><span id="silence-text"></span><div class="timeline" aria-hidden="true"><b id="silence-dot"></b></div><span>Sun 8 pm ET</span></div>
      <div class="q">Where will ${m.ticker}'s first print after the weekend land?</div>
      <div class="sides" role="group" aria-label="Side">
        ${[0, 1, 2].map((k) => `<button type="button" class="side s${k}" data-side="${k}" aria-pressed="${S.side === k}" ${open ? '' : 'disabled'}>
          <div class="lab">${SIDES[k]}</div><div class="rng">${ranges[k]}</div><div class="rng">${bounds[k]}</div>
          <div class="mult">×${mult(k).toFixed(2)}</div><div class="pl">payout per tUSD · pool ${usd(m.pool[k], 0)}</div></button>`).join('')}
      </div>
      <div class="amount">
        <label for="amt">Amount</label><input id="amt" inputmode="decimal" value="${S.amount}" aria-describedby="amt-err" />
        ${[10, 25, 100].map((v) => `<button type="button" class="chipbtn" data-amt="${v}">${v}</button>`).join('')}
        <span class="bal">Balance <span class="mono">${usd(S.balance)}</span> tUSD · <button type="button" class="linkbtn" id="faucet">get test tUSD</button></span>
      </div>
      <button type="button" class="primary" id="take" aria-disabled="${!open}">${open ? label : 'Positions are closed'}</button>
      <div class="field-err" id="amt-err">${esc(S.err)}</div>`;
  } else {
    const k = SIDE_KEY[m.outcome];
    const won = m.state === 1 ? st[m.outcome] : 0n;
    const claim = S.claimable[i] || 0n;
    const verdict = m.state === 1 ? `${SIDES[m.outcome]} wins. ${m.ticker} woke up ${movePct(m)} from Friday evening.` : `Refunded. ${m.settleRoundId ? `${m.ticker} woke up ${movePct(m)}, but nobody had taken ${SIDES[m.outcome]}.` : ''}`;
    body = `
      <div class="outcome">
        <div class="ocard"><div class="k">Friday's last print</div><div class="v">${px(m.refAnswer)}</div><div class="t">${fmtTime(m.refUpdatedAt)}</div></div>
        <div class="arrow ${m.state === 1 ? k : 'VOID'}">${m.settleRoundId ? movePct(m) : '—'}</div>
        <div class="ocard"><div class="k">First print after the weekend</div><div class="v">${m.settleRoundId ? px(m.settleAnswer) : '—'}</div><div class="t">${m.settleRoundId ? fmtTime(m.settleUpdatedAt) : ''}</div></div>
      </div>
      <div class="verdict">${verdict}</div>
      ${m.state === 1 && mine > 0n ? `<p class="muted">${won > 0n ? (claim > 0n ? `Your ${SIDES[m.outcome]} position won.` : 'Your payout is in your demo wallet.') : 'Your position did not win this time.'}</p>` : ''}
      ${claim > 0n ? `<button type="button" class="primary" id="claim">Claim ${usd(claim)} tUSD</button>` :
        `<button type="button" class="primary" id="next">${mine > 0n ? (won > 0n ? 'Claimed. See the next market' : 'See the next market') : 'See the next market'}</button>`}`;
  }
  const posRows = [0, 1, 2].filter((k) => st[k] > 0n).map((k) => {
    const est = m.pool[k] > 0n ? (st[k] * t) / m.pool[k] : 0n;
    const after = m.state === 0 ? `pays ${usd(est)} if ${SIDES[k]}` : m.state === 2 ? 'refunded' : k === m.outcome ? 'won' : 'lost';
    return `<tr><td><span class="res ${SIDE_KEY[k]}">${SIDES[k]}</span></td><td class="num">${usd(st[k])} tUSD</td><td class="num muted">${after}</td></tr>`;
  }).join('');
  $('trade').innerHTML = `
    <div class="mhead">
      <div><div class="big">${m.ticker}</div><div class="sub">Coinbase ${m.ticker} NAV feed · band ±${band.toFixed(2)}%</div></div>
      <div class="ref"><div class="px">${px(m.refAnswer)}</div><div class="sub">Friday's last print · ${fmtTime(m.refUpdatedAt)}</div></div>
    </div>
    ${body}
    <div class="stage" aria-live="polite">${S.busy ? `<span class="spin"></span>${S.busy}` : ''}</div>
    <div class="pos"><h3>Your positions</h3>${posRows ? `<table>${posRows}</table>` : '<div class="empty">None yet in this market.</div>'}</div>`;
  renderClock();
}

function renderProof() {
  const m = S.markets[S.sel]; if (!m) return;
  const f = dep.feeds[m.ticker];
  const settleBlock = m.settleRoundId
    ? `<dt>Settled with</dt><dd>${roundLabel(m.settleRoundId)}<br><span class="mono">${px(m.settleAnswer)}</span> · ${fmtTime(m.settleUpdatedAt)}</dd><dt>Move</dt><dd class="mono">${movePct(m)} (${m.moveBps} bps) → ${STATE[m.state] === 'VOID' ? 'refund' : SIDES[m.outcome]}</dd>`
    : `<dt>Settles with</dt><dd>first round printed at or after ${fmtTime(dep.closeTime)}</dd>`;
  const ev = S.log.filter((l) => (l.ev.eventName === 'RoundMirrored' ? l.addr === f.replay.toLowerCase() : Number(l.ev.args?.id) === S.ids[S.sel])).slice(0, 6);
  const line = (l) => {
    const a = l.ev.args; const who = l.by.toLowerCase() === dep.relayer.toLowerCase() ? 'relayer' : 'you';
    const txt = {
      PositionTaken: () => `You took ${SIDES[a.side]} · ${usd(a.amount, 0)} tUSD`,
      Settled: () => `Settled ${SIDES[a.outcome]} (${a.moveBps} bps) by ${who}`,
      Voided: () => `Refund: ${esc(a.reason)}`,
      Claimed: () => `Claimed ${usd(a.amount)} tUSD`,
      RoundMirrored: () => `Mirrored ${roundLabel(a.roundId)} · ${px(a.answer)}`,
      MarketCreated: () => 'Market created',
    }[l.ev.eventName];
    return txt ? `<li><span>${txt()}</span><span class="h">blk ${l.block} · ${l.hash.slice(0, 8)}</span></li>` : '';
  };
  $('proof').innerHTML = `
    <h2>How it settles</h2>
    <ol class="rules">
      <li>Opens only after the feed has been silent for 6 h.</li>
      <li>Settles on the first feed round printed after close. The round before it must be Friday evening's.</li>
      <li>Early print, no winners, or no print in 3 days: full refunds.</li>
    </ol>
    <dl class="kv">
      <dt>Feed</dt><dd>Coinbase ${m.ticker} on Base mainnet<br><a href="https://basescan.org/address/${f.mainnet}" target="_blank" rel="noopener" class="mono">${short(f.mainnet)}</a></dd>
      <dt>This demo</dt><dd>Local chain: replay code at the same address. A relayer copies the real mainnet rounds (same ids, values, times); each can be checked on Basescan.</dd>
      <dt>Reference</dt><dd>${roundLabel(m.refRoundId)}<br><span class="mono">${px(m.refAnswer)}</span> · ${fmtTime(m.refUpdatedAt)}</dd>
      ${settleBlock}
    </dl>
    ${m.state === 0 ? '<button type="button" class="btn-quiet" id="early">Try to settle now</button>' : ''}
    <h3>Onchain activity</h3>
    <ul class="log">${ev.map(line).join('') || '<li class="empty">No transactions in this session yet.</li>'}</ul>`;
}

function renderLive() {
  if (!S.live.length) return;
  const now = Date.now() / 1000;
  $('live-rows').innerHTML = S.live.map((l) => `<tr><td class="tk">${l.ticker}</td><td class="num">${px(l.answer)}</td><td class="muted small">${now - l.updatedAt > 6 * 3600 ? `silent ${dur(now - l.updatedAt)}` : 'printing'}</td></tr>`).join('');
  $('live-note').textContent = 'live on Base mainnet · read ' + fmtTime(Date.now() / 1000);
  // Say which day the live feeds were read, so a weekday read (all printing) is not mistaken for the frozen weekend in the replay above.
  const day = new Date().toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
  const weekend = day === 'Sat' || day === 'Sun';
  const quiet = S.live.filter((l) => now - l.updatedAt > 6 * 3600).length;
  $('live-title').textContent = `${weekend ? 'This weekend' : 'Today'} (${day})${quiet === 0 ? ': feeds printing' : quiet === S.live.length ? ': feeds silent' : ''}`;
}
function render() { renderRows(); renderTrade(); renderProof(); }

/* ---------- actions ---------- */
function safeAmt() { try { const v = parseUnits(String(S.amount || '0'), 6); return v > 0n ? v : 0n; } catch { return 0n; } }
async function busy(text, fn) {
  if (S.busy) return;
  S.busy = text; S.err = ''; renderTrade();
  try { await fn((t) => { S.busy = t; renderTrade(); }); }
  catch (e) {
    // One place per error: under the amount field when the trade form is on screen, otherwise a toast.
    S.err = plain(e); if (!$('amt-err')) toast(S.err, true);
  }
  finally { S.busy = ''; await load().catch(() => {}); render(); }
}
async function take() {
  const m = S.markets[S.sel];
  if (S.side === null) { S.err = 'Pick Down, Flat or Up first.'; renderTrade(); return; }
  const amt = safeAmt();
  if (amt === 0n) { S.err = 'Enter an amount above 0.'; renderTrade(); return; }
  if (amt > S.balance) { S.err = `You have ${usd(S.balance)} tUSD. Lower the amount or get test tUSD.`; renderTrade(); return; }
  await busy('Approving tUSD for GapMarket (one time)…', async (step) => {
    if (S.allowance < amt) await send(dep.token, 'TestUSD', 'approve', [dep.market, maxUint256]);
    step(`Sending your ${SIDES[S.side]} position on ${m.ticker}…`);
    await send(dep.market, 'GapMarket', 'take', [BigInt(S.ids[S.sel]), S.side, amt]);
    toast(`Done: ${SIDES[S.side]} on ${m.ticker} for ${usd(amt, 0)} tUSD`);
    S.side = null;
  });
}
async function findFirstAtOrAfter(feed, t) {
  const [rid, , , upd] = await read(feed, 'ReplayFeed', 'latestRoundData');
  if (Number(upd) < t) return null;
  let r = rid;
  for (;;) {
    try { const [, , , u] = await read(feed, 'ReplayFeed', 'getRoundData', [r - 1n]); if (Number(u) < t) return r; r -= 1n; }
    catch { return r; }
  }
}
async function skip() {
  await busy('Fast-forwarding the local chain to Sunday 8 pm ET…', async (step) => {
    const order = tickers.map((tk) => ({ tk, ...wake[tk] })).sort((a, b) => a.updatedAt - b.updatedAt);
    let lastTs = Number((await pub.getBlock()).timestamp);
    let n = 0;
    for (const w of order) {
      n += 1; step(`Mirroring the real first print from Base mainnet: ${w.tk} (${n}/${order.length})…`);
      const [lid] = await read(dep.feeds[w.tk].replay, 'ReplayFeed', 'latestRoundData');
      if (BigInt(w.roundId) <= lid) continue;
      lastTs = Math.max(w.updatedAt, lastTs + 1); // feeds can print in the same second; blocks cannot
      await rpc('evm_setNextBlockTimestamp', [lastTs]);
      await send(dep.feeds[w.tk].replay, 'ReplayFeed', 'push', [BigInt(w.roundId), BigInt(w.answer), BigInt(w.updatedAt), BigInt(w.updatedAt)], dep.relayer);
    }
    await load();
    n = 0;
    for (const [i, m] of S.markets.entries()) {
      n += 1; if (m.state !== 0) continue;
      step(`Settling ${m.ticker} from its feed rounds (${n}/${S.markets.length})…`);
      const r = await findFirstAtOrAfter(dep.feeds[m.ticker].replay, dep.closeTime);
      if (r) await send(dep.market, 'GapMarket', 'settle', [BigInt(S.ids[i]), r]);
    }
    await syncClock();
    toast('Feeds woke up. Each market settled from its first round after close.');
  });
}
async function trySettleEarly() {
  const m = S.markets[S.sel];
  await busy(`Asking the contract to settle ${m.ticker} now…`, async () => {
    const [rid] = await read(dep.feeds[m.ticker].replay, 'ReplayFeed', 'latestRoundData');
    await send(dep.market, 'GapMarket', 'settle', [BigInt(S.ids[S.sel]), rid]);
  });
}
async function claim() {
  const m = S.markets[S.sel];
  await busy(`Claiming your ${m.ticker} payout…`, async () => {
    await send(dep.market, 'GapMarket', 'claim', [BigInt(S.ids[S.sel])]);
    toast('Payout sent to your demo wallet');
  });
}
async function faucet() {
  await busy('Minting 1,000 test tUSD…', async () => { await send(dep.token, 'TestUSD', 'faucet', []); });
}
async function reset() {
  await busy('Resetting the local chain to Saturday morning…', async () => {
    const r = await fetch('/__demo/reset', { method: 'POST' }).then((x) => x.json()).catch(() => ({ ok: false }));
    if (!r.ok) throw new Error('Reset is not available. Restart "npm run demo".');
    S.log = []; S.side = null; await syncClock();
  });
}

/* ---------- events ---------- */
document.addEventListener('click', (e) => {
  const row = e.target.closest('tr.pick');
  if (row) { S.sel = Number(row.dataset.i); localStorage.setItem('wg.sel', S.sel); S.side = null; S.err = ''; render(); return; }
  const sd = e.target.closest('[data-side]');
  if (sd && !sd.disabled) { S.side = Number(sd.dataset.side); S.err = ''; renderTrade(); return; }
  const ch = e.target.closest('[data-amt]');
  if (ch) { S.amount = ch.dataset.amt; renderTrade(); return; }
  const id = e.target.closest('button')?.id;
  if (id === 'take') take();
  else if (id === 'claim') claim();
  else if (id === 'next') { S.sel = (S.sel + 1) % S.markets.length; render(); }
  else if (id === 'faucet') faucet();
  else if (id === 'skip') skip();
  else if (id === 'early') trySettleEarly();
  else if (id === 'reset') reset();
});
document.addEventListener('keydown', (e) => {
  const row = e.target.closest?.('tr.pick');
  if (row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); row.click(); }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'amt') {
    S.amount = e.target.value; S.err = '';
    const b = $('take'); if (b && S.side !== null) b.textContent = `Take ${SIDES[S.side]} with ${usd(safeAmt(), 0)} tUSD`;
  }
});

async function loadLive() {
  try {
    const rows = await Promise.all(tickers.map(async (tk) => {
      const [, answer, , updatedAt] = await mainnet.readContract({ address: dep.feeds[tk].mainnet, abi: abi.ReplayFeed, functionName: 'latestRoundData' });
      return { ticker: tk, answer, updatedAt: Number(updatedAt) };
    }));
    S.live = rows; renderLive();
  } catch {
    $('live-note').textContent = 'mainnet RPC unreachable';
    S.live = weekend.live.map((l) => ({ ticker: l.ticker, answer: l.latest.answer, updatedAt: l.latest.updatedAt }));
    renderLive(); $('live-note').textContent = `snapshot ${weekend.fetchedAt.slice(0, 10)}`;
  }
}

(async () => {
  // Static first paint from the real Friday prints, so chain reads fill in without moving the layout.
  $('rows').innerHTML = weekend.markets.map((m) => `<tr><td class="tk">${m.ticker}</td><td class="num">${px(m.ref.answer)}</td><td class="num muted">…</td><td></td></tr>`).join('');
  $('live-rows').innerHTML = weekend.live.map((l) => `<tr><td class="tk">${l.ticker}</td><td class="num muted">…</td><td></td></tr>`).join('');
  try { await syncClock(); await load(); render(); }
  catch (e) { $('trade').innerHTML = `<div class="q">Can't reach the local chain</div><p>${esc(plain(e))}</p>`; }
  loadLive();
  setInterval(renderClock, 1000);
})();
