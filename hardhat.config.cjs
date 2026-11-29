require('@nomicfoundation/hardhat-viem');

/** Local chain starts on Saturday 21 Nov 2026 so the demo can replay a real weekend. */
module.exports = {
  solidity: { version: '0.8.24', settings: { optimizer: { enabled: true, runs: 200 } } },
  networks: {
    hardhat: { initialDate: '2026-11-21T09:00:00Z', chainId: 31337 },
    localhost: { url: 'http://127.0.0.1:8545' },
    baseSepolia: {
      url: process.env.BASE_SEPOLIA_RPC || 'https://sepolia.base.org',
      accounts: process.env.DEPLOYER_KEY ? [process.env.DEPLOYER_KEY] : [],
      chainId: 84532,
    },
  },
};
