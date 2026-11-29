import hre from 'hardhat';
import { expect } from 'chai';
import { parseUnits } from 'viem';

const H = 3600;
async function rejects(promise, reason) {
  try { await promise; } catch (e) { expect(String(e.message)).to.include(reason); return; }
  throw new Error('expected revert: ' + reason);
}
const usd = (n) => parseUnits(String(n), 6);
const px = (n) => BigInt(Math.round(n * 1e8));
const PHASE = 2n << 64n;

async function now() { return Number((await (await hre.viem.getPublicClient()).getBlock()).timestamp); }
async function warpTo(t) { await hre.network.provider.send('evm_setNextBlockTimestamp', [t]); await hre.network.provider.send('evm_mine'); }

async function setup() {
  const [relayer, alice, bob, carol] = await hre.viem.getWalletClients();
  const usdT = await hre.viem.deployContract('TestUSD');
  const market = await hre.viem.deployContract('GapMarket', [usdT.address]);
  const feed = await hre.viem.deployContract('ReplayFeed', ['Coinbase NVDA', '0x04689a41629776563E6822F76f2e57D148d28513']);
  const t0 = await now();
  // Friday's last print, 10 hours ago: the feed is frozen.
  await feed.write.push([PHASE + 100n, px(129.82), BigInt(t0 - 10 * H), BigInt(t0 - 10 * H)]);
  for (const w of [alice, bob, carol]) {
    await usdT.write.faucet({ account: w.account });
    await usdT.write.approve([market.address, usd(1000)], { account: w.account });
  }
  const close = t0 + 30 * H;
  await market.write.createMarket([feed.address, 'NVDA', BigInt(close), 100]);
  return { relayer, alice, bob, carol, usdT, market, feed, close };
}

describe('GapMarket', () => {
  it('refuses to open a market while the feed is still printing', async () => {
    const { market, feed } = await setup();
    const t = await now();
    await feed.write.push([PHASE + 101n, px(130), BigInt(t), BigInt(t)]);
    await rejects(market.write.createMarket([feed.address, 'NVDA', BigInt(t + 10 * H), 100]), 'feed is still printing');
  });

  it('settles from the first print after the weekend and pays winners pro rata', async () => {
    const { alice, bob, carol, usdT, market, feed, close } = await setup();
    await market.write.take([0n, 2, usd(30)], { account: alice.account }); // UP
    await market.write.take([0n, 0, usd(50)], { account: bob.account });   // DOWN
    await market.write.take([0n, 2, usd(10)], { account: carol.account }); // UP
    await market.write.take([0n, 1, usd(20)], { account: carol.account }); // FLAT
    await warpTo(close + 2 * H);
    await feed.write.push([PHASE + 101n, px(133.46), BigInt(close + 2 * H), BigInt(close + 2 * H)]); // +2.80%
    await rejects(market.write.settle([0n, PHASE + 100n]), 'round printed before close');
    await market.write.settle([0n, PHASE + 101n]);
    const m = await market.read.getMarket([0n]);
    expect(m.state).to.equal(1);
    expect(m.outcome).to.equal(2);
    expect(m.moveBps).to.equal(280n);
    // pool 110, UP pool 40: alice 30/40*110 = 82.5, carol 10/40*110 = 27.5
    expect(await market.read.claimable([0n, alice.account.address])).to.equal(usd(82.5));
    expect(await market.read.claimable([0n, carol.account.address])).to.equal(usd(27.5));
    expect(await market.read.claimable([0n, bob.account.address])).to.equal(0n);
    await market.write.claim([0n], { account: alice.account });
    expect(await usdT.read.balanceOf([alice.account.address])).to.equal(usd(1000 - 30 + 82.5));
    await rejects(market.write.claim([0n], { account: alice.account }), 'nothing to claim');
  });

  it('rejects a settlement round that is not the first print after close', async () => {
    const { alice, market, feed, close } = await setup();
    await market.write.take([0n, 2, usd(5)], { account: alice.account });
    await warpTo(close + 3 * H);
    await feed.write.push([PHASE + 101n, px(131), BigInt(close + H), BigInt(close + H)]);
    await feed.write.push([PHASE + 102n, px(140), BigInt(close + 3 * H), BigInt(close + 3 * H)]);
    await rejects(market.write.settle([0n, PHASE + 102n]), 'not the first print after close');
  });

  it('closes positions at close time', async () => {
    const { alice, market, close } = await setup();
    await warpTo(close);
    await rejects(market.write.take([0n, 2, usd(5)], { account: alice.account }), 'positions closed');
  });

  it('voids and refunds when the feed printed while positions were open', async () => {
    const { alice, usdT, market, feed, close } = await setup();
    await market.write.take([0n, 2, usd(40)], { account: alice.account });
    const t = await now();
    await feed.write.push([PHASE + 101n, px(131), BigInt(t), BigInt(t)]); // early wake-up
    await warpTo(close + H);
    await feed.write.push([PHASE + 102n, px(132), BigInt(close + H), BigInt(close + H)]);
    await market.write.settle([0n, PHASE + 102n]);
    expect((await market.read.getMarket([0n])).state).to.equal(2);
    await market.write.claim([0n], { account: alice.account });
    expect(await usdT.read.balanceOf([alice.account.address])).to.equal(usd(1000));
  });

  it('voids when nobody took the winning side, and when nobody settles in time', async () => {
    const { alice, market, feed, close } = await setup();
    await market.write.take([0n, 0, usd(10)], { account: alice.account }); // DOWN only
    await warpTo(close + H);
    await feed.write.push([PHASE + 101n, px(140), BigInt(close + H), BigInt(close + H)]);
    await market.write.settle([0n, PHASE + 101n]);
    expect((await market.read.getMarket([0n])).state).to.equal(2);
    expect(await market.read.claimable([0n, alice.account.address])).to.equal(usd(10));

    const b = await setup();
    await b.market.write.take([0n, 2, usd(10)], { account: b.alice.account });
    await rejects(b.market.write.voidExpired([0n]), 'not expired');
    await warpTo(b.close + 3 * 24 * H + 1);
    await b.market.write.voidExpired([0n]);
    expect(await b.market.read.claimable([0n, b.alice.account.address])).to.equal(usd(10));
  });
});
