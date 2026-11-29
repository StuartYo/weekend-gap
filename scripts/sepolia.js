// Base Sepolia deployment and relayer. Needs DEPLOYER_KEY (a testnet-only key with Sepolia ETH) in the environment.
//   npx hardhat run --network baseSepolia scripts/sepolia.js            deploy (once) or relay newer mainnet rounds
//   OPEN_CLOSE=2026-12-06T23:00:00Z npx hardhat run --network baseSepolia scripts/sepolia.js   also open this weekend's markets
// Never commit the key. Addresses are written to sepolia-deployment.json.
import hre from 'hardhat';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, http } from 'viem';
import { base } from 'viem/chains';
import { FEEDS } from './feeds.mjs';

const FILE = 'sepolia-deployment.json';
const AGG = [{ type: 'function', name: 'latestRoundData', stateMutability: 'view', inputs: [], outputs: [
  { type: 'uint80' }, { type: 'int256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint80' }] }];
const mainnet = createPublicClient({ chain: base, transport: http(process.env.BASE_RPC || 'https://mainnet.base.org') });

let dep = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : null;
if (!dep) {
  const token = await hre.viem.deployContract('TestUSD');
  const market = await hre.viem.deployContract('GapMarket', [token.address]);
  const feeds = {};
  for (const [tk, src] of Object.entries(FEEDS)) feeds[tk] = { replay: (await hre.viem.deployContract('ReplayFeed', [`Coinbase ${tk}`, src])).address, mainnet: src };
  dep = { chainId: 84532, token: token.address, market: market.address, feeds };
  writeFileSync(FILE, JSON.stringify(dep, null, 2));
  console.log('deployed', dep);
}

for (const [tk, f] of Object.entries(dep.feeds)) {
  const [rid, answer, startedAt, updatedAt] = await mainnet.readContract({ address: f.mainnet, abi: AGG, functionName: 'latestRoundData' });
  const replay = await hre.viem.getContractAt('ReplayFeed', f.replay);
  if (rid > (await replay.read.latestId())) {
    await replay.write.push([rid, answer, startedAt, updatedAt]);
    console.log('mirrored', tk, rid.toString(), Number(answer) / 1e8);
  }
}

if (process.env.OPEN_CLOSE) {
  const close = BigInt(Math.floor(Date.parse(process.env.OPEN_CLOSE) / 1000));
  const market = await hre.viem.getContractAt('GapMarket', dep.market);
  for (const [tk, f] of Object.entries(dep.feeds)) {
    await market.write.createMarket([f.replay, tk, close, 100]);
    console.log('opened', tk);
  }
}
