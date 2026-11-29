import hre from 'hardhat';
import { expect } from 'chai';
import { parseUnits } from 'viem';

const H = 3600;
const DAY = 24 * H;
const usd = (n) => parseUnits(String(n), 6);
const PHASE = 2n << 64n;
const REF = PHASE + 100n;
const REF_PX = 100_000_000_00n; // $100.00, 8 decimals: 1 bps = 0.01 USD = 1_000_000 units

async function rejects(promise, reason) {
  try { await promise; } catch (e) { expect(String(e.message)).to.include(reason); return; }
  throw new Error('expected revert: ' + reason);
}
async function now() { return Number((await (await hre.viem.getPublicClient()).getBlock()).timestamp); }
async function warpTo(t) { await hre.network.provider.send('evm_setNextBlockTimestamp', [t]); await hre.network.provider.send('evm_mine'); }
const pxBps = (bps) => REF_PX + (REF_PX * BigInt(bps)) / 10_000n;

async function setup({ frozenHours = 10 } = {}) {
  const [relayer, alice, bob, carol, mallory] = await hre.viem.getWalletClients();
  const usdT = await hre.viem.deployContract('TestUSD');
  const feeds = [];
  for (let i = 0; i < 8; i++) feeds.push(await hre.viem.deployContract('ReplayFeed', ['0x04689a41629776563E6822F76f2e57D148d28513']));
  const market = await hre.viem.deployContract('GapMarket', [usdT.address, feeds.map((f) => f.address)]);
  const t0 = await now();
  for (const f of feeds) await f.write.push([REF, REF_PX, BigInt(t0 - frozenHours * H), BigInt(t0 - frozenHours * H)]);
  for (const w of [alice, bob, carol, mallory]) {
    await usdT.write.faucet({ account: w.account });
    await usdT.write.approve([market.address, usd(1000)], { account: w.account });
  }
  const close = t0 + 30 * H;
  await market.write.createMarket([0, BigInt(close), 100]);
  const feed = feeds[0];
  const wake = async (bps, at = close + 2 * H, rid = REF + 1n) => {
    await warpTo(at);
    await feed.write.push([rid, pxBps(bps), BigInt(at), BigInt(at)]);
  };
  return { relayer, alice, bob, carol, mallory, usdT, market, feeds, feed, close, wake };
}
const state = async (market, id = 0n) => (await market.read.getMarket([id])).state;

describe('GapMarket: feeds are fixed', () => {
  it('stores the eight feeds and tickers from the constructor', async () => {
    const { market, feeds } = await setup();
    for (let i = 0; i < 8; i++) expect((await market.read.feedAt([i])).toLowerCase()).to.equal(feeds[i].address.toLowerCase());
    expect(await market.read.tickerAt([0])).to.equal('NVDA');
    expect(await market.read.tickerAt([7])).to.equal('COIN');
    await rejects(market.read.feedAt([8]), 'unknown feed');
  });

  it('cannot open a market on a fake feed', async () => {
    const { market, mallory } = await setup();
    const fake = await hre.viem.deployContract('ReplayFeed', ['0x0000000000000000000000000000000000000001'], { client: { wallet: mallory } });
    const t = await now();
    await fake.write.push([1n, 1n, BigInt(t - DAY), BigInt(t - DAY)], { account: mallory.account });
    // The only way to name a feed is its index; index 8 and above do not exist.
    await rejects(market.write.createMarket([8, BigInt(t + H), 100], { account: mallory.account }), 'unknown feed');
    await rejects(market.write.createMarket([255, BigInt(t + H), 100], { account: mallory.account }), 'unknown feed');
    const m = await market.read.getMarket([0n]);
    expect(m.feed.toLowerCase()).to.not.equal(fake.address.toLowerCase());
  });
});

describe('GapMarket: opening', () => {
  it('refuses to open while the feed is still printing (under 6 h)', async () => {
    const { market, feeds } = await setup({ frozenHours: 10 });
    const t = await now();
    await feeds[1].write.push([REF + 1n, REF_PX, BigInt(t - 5 * H), BigInt(t - 5 * H)]);
    await rejects(market.write.createMarket([1, BigInt(t + 10 * H), 100]), 'feed is still printing');
  });
  it('checks close time and band', async () => {
    const { market } = await setup();
    const t = await now();
    await rejects(market.write.createMarket([2, BigInt(t - 1), 100]), 'close time passed');
    await rejects(market.write.createMarket([2, BigInt(t + 3 * DAY + 60), 100]), 'close time too far');
    await rejects(market.write.createMarket([2, BigInt(t + H), 0]), 'band');
    await rejects(market.write.createMarket([2, BigInt(t + H), 5000]), 'band');
  });
  it('refuses a non-positive reference', async () => {
    const { market, feeds } = await setup();
    const t = await now();
    await feeds[3].write.push([REF + 1n, 0n, BigInt(t - 7 * H), BigInt(t - 7 * H)]);
    await rejects(market.write.createMarket([3, BigInt(t + H), 100]), 'bad reference');
  });
});

describe('GapMarket: positions', () => {
  it('accepts a position one second before close, not at close', async () => {
    const { alice, market, close } = await setup();
    await hre.network.provider.send('evm_setNextBlockTimestamp', [close - 1]);
    await market.write.take([0n, 2, usd(5)], { account: alice.account });
    await rejects(market.write.take([0n, 2, usd(5)], { account: alice.account }), 'positions closed');
  });
  it('closes positions as soon as the feed prints', async () => {
    const { alice, market, feed } = await setup();
    const t = await now();
    await feed.write.push([REF + 1n, pxBps(300), BigInt(t), BigInt(t)]);
    await rejects(market.write.take([0n, 2, usd(5)], { account: alice.account }), 'feed printed');
  });
  it('rejects zero amounts', async () => {
    const { alice, market } = await setup();
    await rejects(market.write.take([0n, 1, 0n], { account: alice.account }), 'amount');
  });
});

describe('GapMarket: settlement', () => {
  for (const [bps, side, name] of [[100, 2, 'UP at +100 bps'], [99, 1, 'FLAT at +99 bps'], [-99, 1, 'FLAT at -99 bps'], [-100, 0, 'DOWN at -100 bps'], [-450, 0, 'DOWN at -450 bps'], [0, 1, 'FLAT at 0']]) {
    it(name, async () => {
      const { alice, bob, carol, market, wake } = await setup();
      await market.write.take([0n, 0, usd(10)], { account: alice.account });
      await market.write.take([0n, 1, usd(20)], { account: bob.account });
      await market.write.take([0n, 2, usd(30)], { account: carol.account });
      await wake(bps);
      await market.write.settle([0n, REF + 1n]);
      const m = await market.read.getMarket([0n]);
      expect(m.state).to.equal(1);
      expect(m.outcome).to.equal(side);
      expect(m.moveBps).to.equal(BigInt(bps));
    });
  }

  it('pays winners pro rata and never more than the pool', async () => {
    const { alice, bob, carol, usdT, market, wake } = await setup();
    await market.write.take([0n, 2, usd(30)], { account: alice.account });
    await market.write.take([0n, 0, usd(50)], { account: bob.account });
    await market.write.take([0n, 2, usd(10)], { account: carol.account });
    await market.write.take([0n, 1, usd(20)], { account: carol.account });
    await wake(280);
    await market.write.settle([0n, REF + 1n]);
    expect(await market.read.claimable([0n, alice.account.address])).to.equal(usd(82.5));
    expect(await market.read.claimable([0n, carol.account.address])).to.equal(usd(27.5));
    expect(await market.read.claimable([0n, bob.account.address])).to.equal(0n);
    await market.write.claim([0n], { account: alice.account });
    await market.write.claim([0n], { account: carol.account });
    expect(await usdT.read.balanceOf([market.address])).to.equal(0n);
    await rejects(market.write.claim([0n], { account: alice.account }), 'nothing to claim');
  });

  it('invariant: total payouts never exceed the pool (random stakes)', async () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let round = 0; round < 3; round++) {
      const { alice, bob, carol, mallory, usdT, market, wake } = await setup();
      const ws = [alice, bob, carol, mallory];
      for (const w of ws) for (let k = 0; k < 3; k++) {
        const a = BigInt(Math.floor(rnd() * 97_000_000) + 1);
        await market.write.take([0n, Math.floor(rnd() * 3), a], { account: w.account });
      }
      await wake(Math.floor(rnd() * 600) - 300);
      await market.write.settle([0n, REF + 1n]);
      const pool = await usdT.read.balanceOf([market.address]);
      let paid = 0n;
      for (const w of ws) paid += await market.read.claimable([0n, w.account.address]);
      expect(paid <= pool).to.equal(true);
      if ((await market.read.getMarket([0n])).state === 1) expect(pool - paid < 4n).to.equal(true); // rounding dust only
    }
  });

  it('rejects settling before close, with a round before close, or with a later round', async () => {
    const { alice, market, feed, close } = await setup();
    await market.write.take([0n, 2, usd(5)], { account: alice.account });
    await rejects(market.write.settle([0n, REF]), 'still open');
    await warpTo(close + 3 * H);
    await rejects(market.write.settle([0n, REF]), 'round printed before close');
    await feed.write.push([REF + 1n, pxBps(100), BigInt(close + H), BigInt(close + H)]);
    await feed.write.push([REF + 2n, pxBps(900), BigInt(close + 3 * H), BigInt(close + 3 * H)]);
    await rejects(market.write.settle([0n, REF + 2n]), 'not the first print after close');
  });

  it('cannot settle twice or after a void', async () => {
    const { alice, market, wake } = await setup();
    await market.write.take([0n, 2, usd(5)], { account: alice.account });
    await wake(200);
    await market.write.settle([0n, REF + 1n]);
    await rejects(market.write.settle([0n, REF + 1n]), 'not open');
    const b = await setup();
    await b.market.write.take([0n, 0, usd(5)], { account: b.alice.account });
    await b.wake(200); // only DOWN taken, UP wins -> void
    await b.market.write.settle([0n, REF + 1n]);
    expect(await state(b.market)).to.equal(2);
    await rejects(b.market.write.settle([0n, REF + 1n]), 'not open');
  });

  it('voids on a non-positive settlement answer', async () => {
    const { alice, market, feed, close } = await setup();
    await market.write.take([0n, 2, usd(5)], { account: alice.account });
    await warpTo(close + H);
    await feed.write.push([REF + 1n, -1n, BigInt(close + H), BigInt(close + H)]);
    await market.write.settle([0n, REF + 1n]);
    expect(await state(market)).to.equal(2);
  });

  it('voids when a new feed phase starts', async () => {
    const { alice, market, feed, close } = await setup();
    await market.write.take([0n, 2, usd(5)], { account: alice.account });
    await warpTo(close + H);
    const newPhase = (3n << 64n) + 1n;
    await feed.write.push([newPhase, pxBps(200), BigInt(close + H), BigInt(close + H)]);
    await market.write.settle([0n, newPhase]);
    expect(await state(market)).to.equal(2);
  });
});

describe('GapMarket: refunds', () => {
  it('refunds every side when the feed printed while positions were open', async () => {
    const { alice, bob, carol, usdT, market, feed, close } = await setup();
    await market.write.take([0n, 0, usd(11)], { account: alice.account });
    await market.write.take([0n, 1, usd(22)], { account: bob.account });
    await market.write.take([0n, 2, usd(33)], { account: carol.account });
    await market.write.take([0n, 0, usd(4)], { account: carol.account });
    // Feed wakes early (positions now refused), then prints again after close.
    const t = await now();
    await feed.write.push([REF + 1n, pxBps(50), BigInt(t), BigInt(t)]);
    await warpTo(close + H);
    await feed.write.push([REF + 2n, pxBps(300), BigInt(close + H), BigInt(close + H)]);
    await market.write.settle([0n, REF + 2n]);
    expect(await state(market)).to.equal(2);
    for (const [w, amt] of [[alice, 11], [bob, 22], [carol, 37]]) {
      expect(await market.read.claimable([0n, w.account.address])).to.equal(usd(amt));
      await market.write.claim([0n], { account: w.account });
    }
    expect(await usdT.read.balanceOf([market.address])).to.equal(0n);
  });

  it('voidExpired only after the settlement window', async () => {
    const { alice, market, close } = await setup();
    await market.write.take([0n, 2, usd(10)], { account: alice.account });
    const voidAfter = close + 3 * DAY;
    await hre.network.provider.send('evm_setNextBlockTimestamp', [voidAfter]);
    await rejects(market.write.voidExpired([0n]), 'not expired');
    await market.write.voidExpired([0n]);
    expect(await market.read.claimable([0n, alice.account.address])).to.equal(usd(10));
  });
});
