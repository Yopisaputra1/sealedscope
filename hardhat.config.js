require("@nomicfoundation/hardhat-ethers");
const accounts = process.env.PRIVATE_KEY ? [process.env.PRIVATE_KEY] : [];
module.exports = {
  solidity: { version: "0.8.27", settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "cancun" } },
  networks: {
    bscTestnet: {
      url: process.env.RPC_URL || "https://data-seed-prebsc-2-s1.bnbchain.org:8545",
      chainId: 97,
      accounts,
    },
  },
};
