import "dotenv/config";
import { ethers } from "ethers";
import sqlite3 from "sqlite3";

if (!process.env.BASE_RPC) {
  throw new Error("❌ BASE_RPC missing in .env");
}

if (!process.env.USDC_ADDRESS) {
  throw new Error("❌ USDC_ADDRESS missing in .env");
}

const provider = new ethers.JsonRpcProvider(process.env.BASE_RPC);
const USDC_ADDRESS = process.env.USDC_ADDRESS;
const MERCHANT_WALLET = process.env.MERCHANT_WALLET;

const db = new sqlite3.Database("./stablepay.db");

// v6 compatible Interface
const iface = new ethers.Interface([
  "event Transfer(address indexed from, address indexed to, uint256 value)"
]);

let lastBlock = await provider.getBlockNumber();

console.log("💡 StablePay listener started...");
console.log("🔎 Starting from block:", lastBlock);

// Poll every 15 seconds
setInterval(async () => {
  try {
    const currentBlock = await provider.getBlockNumber();
    if (currentBlock <= lastBlock) return;

    const logs = await provider.getLogs({
      address: USDC_ADDRESS,
      fromBlock: lastBlock + 1,
      toBlock: currentBlock,
      topics: [
        iface.getEvent("Transfer").topic // ✅ FIXED: v6-compatible
      ]
    });

    for (const log of logs) {
      let parsed;
      try {
        parsed = iface.parseLog(log);
      } catch (err) {
        console.warn("Skipped log, does not match Transfer event:", log);
        continue; // skip logs that don't match
      }

      if (!parsed || !parsed.args) continue;

      const from = parsed.args.from;
      const to = parsed.args.to;

      if (!from || !to) continue;

      const amount = Number(ethers.formatUnits(parsed.args.value, 6));

      if (to.toLowerCase() === MERCHANT_WALLET.toLowerCase()) {
        console.log(`✅ USDC received: ${amount} from ${from}`);
        // handle invoice matching here
      }
    }

    lastBlock = currentBlock;
  } catch (err) {
    console.error("Listener error:", err.message);
  }
}, 15_000);
