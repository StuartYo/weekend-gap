// Base Sepolia deployment and relayer. Deploy script included, not yet run.
// Needs DEPLOYER_KEY (a testnet-only key with Sepolia ETH) in the environment.
//   npx hardhat run --network baseSepolia scripts/sepolia.js            deploy (once) or relay newer mainnet rounds
//   OPEN_CLOSE=2026-12-06T23:00:00Z npx hardhat run --network baseSepolia scripts/sepolia.js   also open this weekend's markets
// Never commit the key. Addresses are written to sepolia-deployment.json.
import hre from 'hardhat';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, http } from 'viem';
import { base } from 'viem/chains';
import { FEEDS } from './feeds.mjs';
import { Attribution } from 'ox/erc8021';

// Base Builder Code (ERC-8021) appended to every relay and market-opening transaction.
const dataSuffix = Attribution.toDataSuffix({ codes: [process.env.BUILDER_CODE || 'bc_qff3sfrq'] });

const FILE = 'sepolia-deployment.json';
const OUT = [{ type: 'uint80' }, { type: 'int256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint80' }];
const AGG = [
  { type: 'function', name: 'latestRoundData', stateMutability: 'view', inputs: [], outputs: OUT },
  { type: 'function', name: 'getRoundData', stateMutability: 'view', inputs: [{ type: 'uint80' }], outputs: OUT },
];
const mainnet = createPublicClient({ chain: base, transport: http(process.env.BASE_RPC || 'https://mainnet.base.org') });

let dep = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : null;
if (!dep) {
  const token = await hre.viem.deployContract('TestUSD');
  const feeds = {};
  for (const [tk, src] of Object.entries(FEEDS)) feeds[tk] = { replay: (await hre.viem.deployContract('ReplayFeed', [src])).address, mainnet: src };
  // Feed order is fixed: NVDA, AAPL, TSLA, MSFT, AMZN, GOOGL, META, COIN.
  const market = await hre.viem.deployContract('GapMarket', [token.address, Object.keys(FEEDS).map((tk) => feeds[tk].replay)]);
  dep = { chainId: 84532, token: token.address, market: market.address, feeds };
  writeFileSync(FILE, JSON.stringify(dep, null, 2));
  console.log('deployed', dep);
}

// Mirror every round in order, from the replay's latest round + 1 up to the mainnet latest round.
// Skipping rounds would break settlement, which needs the round right before the settlement round.
const LOW = (1n << 64n) - 1n;
for (const [tk, f] of Object.entries(dep.feeds)) {
  const [latest] = await mainnet.readContract({ address: f.mainnet, abi: AGG, functionName: 'latestRoundData' });
  const replay = await hre.viem.getContractAt('ReplayFeed', f.replay);
  const have = await replay.read.latestId();
  // First run, or the mainnet feed moved to a new phase: start from its latest round.
  let next = have === 0n || (have >> 64n) !== (latest >> 64n) ? latest : have + 1n;
  for (; next <= latest; next++) {
    if ((next & LOW) === 0n) continue;
    const [rid, answer, startedAt, updatedAt] = await mainnet.readContract({ address: f.mainnet, abi: AGG, functionName: 'getRoundData', args: [next] });
    await replay.write.push([rid, answer, startedAt, updatedAt], { dataSuffix });
    console.log('mirrored', tk, rid.toString(), Number(answer) / 1e8);
  }
}

if (process.env.OPEN_CLOSE) {
  const close = BigInt(Math.floor(Date.parse(process.env.OPEN_CLOSE) / 1000));
  const market = await hre.viem.getContractAt('GapMarket', dep.market);
  for (const [i, tk] of Object.keys(dep.feeds).entries()) {
    await market.write.createMarket([i, close, 100], { dataSuffix });
    console.log('opened', tk);
  }
}
