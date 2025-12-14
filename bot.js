// bot.js - StablePay Telegram Bot with Smart-Contract Fee Enforcement
import "dotenv/config";
import TelegramBot from "node-telegram-bot-api";
import db from "./db.js";
import { ethers } from "ethers";

// --- SETUP TELEGRAM BOT ---
const bot = new TelegramBot(process.env.BOT_TOKEN, { polling: true });

// --- SETUP ETH/BASE CONTRACT ---
const provider = new ethers.JsonRpcProvider(process.env.BASE_RPC);
const wallet = new ethers.Wallet(process.env.PRIVATE_KEY, provider);

const contractAbi = [
  "function pay(address merchant, uint256 amount) external"
];
const contract = new ethers.Contract(process.env.CONTRACT_ADDRESS, contractAbi, wallet);

// --- SMART-CONTRACT PAYMENT FUNCTION ---
async function payMerchant(merchantAddress, amount) {
    try {
        const tx = await contract.pay(
            merchantAddress,
            ethers.parseUnits(amount.toString(), 6) // USDC has 6 decimals
        );
        await tx.wait();
        console.log("✅ Payment sent via contract", tx.hash);
        return tx.hash;
    } catch (err) {
        console.error("❌ Contract payment failed:", err);
        throw err;
    }
}

// --- TELEGRAM COMMANDS ---
bot.onText(/\/start/, (msg) => {
  bot.sendMessage(
    msg.chat.id,
    "Welcome 👋\nUse /setwallet <address> to begin"
  );
});

bot.onText(/\/setwallet (.+)/, (msg, match) => {
  const walletAddress = match[1];

  db.run(
    "INSERT OR REPLACE INTO users (telegram_id, wallet) VALUES (?, ?)",
    [msg.chat.id, walletAddress]
  );

  bot.sendMessage(msg.chat.id, "✅ Wallet saved");
});

// --- CREATE INVOICE & SEND LINK ---
bot.onText(/\/invoice (.+)/, async (msg, match) => {
  const [amount] = match[1].split(" ");
  const expires = Date.now() + 30 * 60 * 1000; // 30 min expiry

  db.get(
    "SELECT wallet FROM users WHERE telegram_id = ?",
    [msg.chat.id],
    async (err, user) => {
      if (!user) {
        return bot.sendMessage(msg.chat.id, "⚠️ Set your wallet first using /setwallet");
      }

      // Insert invoice
      db.run(
        `INSERT INTO invoices (telegram_id, wallet, amount, status, expires_at)
         VALUES (?, ?, ?, 'pending', ?)`,
        [msg.chat.id, user.wallet, amount, expires],
        async function () {
          const invoiceId = this.lastID;

          // Optional: auto-pay via smart contract immediately (if you want)
          // const txHash = await payMerchant(user.wallet, amount);

          bot.sendMessage(
            msg.chat.id,
            `🧾 Invoice #${invoiceId}\nAmount: ${amount} USDC\n\nPay here:\nhttp://localhost:3000/pay/${invoiceId}`
            // Optional: `\nPayment Tx: ${txHash}` if auto-payment is used
          );
        }
      );
    }
  );
});

// --- OPTIONAL: MANUAL PAYMENT COMMAND (Trigger smart-contract payment) ---
bot.onText(/\/payinvoice (\d+)/, (msg, match) => {
  const invoiceId = match[1];

  db.get(
    "SELECT * FROM invoices WHERE id = ? AND status='pending'",
    [invoiceId],
    async (err, invoice) => {
      if (!invoice) return bot.sendMessage(msg.chat.id, "Invoice not found or already paid.");

      try {
        const txHash = await payMerchant(invoice.wallet, invoice.amount);

        db.run(
          "UPDATE invoices SET status='paid', tx_hash=? WHERE id=?",
          [txHash, invoiceId]
        );

        bot.sendMessage(
          msg.chat.id,
          `✅ Invoice #${invoiceId} paid via smart contract!\nTx: https://basescan.org/tx/${txHash}`
        );
      } catch (err) {
        bot.sendMessage(msg.chat.id, "❌ Payment failed. Check logs.");
      }
    }
  );
});

console.log("🤖 Telegram bot is running...");
