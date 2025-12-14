// server.js
import "dotenv/config";
import express from "express";
import bodyParser from "body-parser";
import path from "path";
import { fileURLToPath } from "url";
import db from "./db.js";
import axios from "axios";
import crypto from "crypto";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const PORT = process.env.PORT || 3000;

app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// Checkout page
app.get("/pay/:id", async (req, res) => {
  const invoiceId = req.params.id;
  db.get("SELECT * FROM invoices WHERE id = ?", [invoiceId], (err, invoice) => {
    if (err) return res.status(500).send("DB error");
    if (!invoice) return res.status(404).send("Invoice not found");

    // DEBUG: log invoice
    console.log("Rendering pay.ejs with invoice:", invoice);

    res.render("pay", { invoice });
  });
});


// AJAX invoice status
app.get("/status/:invoiceId", (req, res) => {
    const invoiceId = req.params.invoiceId;
    db.get("SELECT status FROM invoices WHERE id=?", [invoiceId], (err, invoice) => {
        if (!invoice) return res.json({ status: "not_found" });
        res.json({ status: invoice.status });
    });
});

// Merchant dashboard
app.get("/dashboard/:telegram_id", (req, res) => {
    const telegram_id = req.params.telegram_id;
    db.all("SELECT * FROM invoices WHERE telegram_id=?", [telegram_id], (err, invoices) => {
        if (err) return res.send("Error fetching invoices");
        res.render("dashboard", { invoices, telegram_id });
    });
});

// app.get("/dashboard", (req, res) => {
//   db.all(
//     "SELECT * FROM invoices ORDER BY id DESC",
//     [],
//     (err, invoices) => {
//       res.render("dashboard", { invoices });
//     }
//   );
// });


// Merchant analytics
app.get("/analytics/:telegram_id", (req, res) => {
    const telegram_id = req.params.telegram_id;
    db.all("SELECT * FROM invoices WHERE telegram_id=?", [telegram_id], (err, rows) => {
        if (err) return res.send("Error fetching analytics");

        let totalRevenue = 0, totalFees = 0, paidInvoices = 0, pendingInvoices = 0;
        rows.forEach(inv => {
            if (inv.status === "paid") {
                paidInvoices++;
                totalRevenue += inv.amount;
                totalFees += inv.amount * 0.01;
            } else {
                pendingInvoices++;
            }
        });

        res.send(`
            <h2>Analytics for Merchant ${telegram_id}</h2>
            <p>Total Paid Invoices: ${paidInvoices}</p>
            <p>Total Pending Invoices: ${pendingInvoices}</p>
            <p>Total Revenue (USDC): ${totalRevenue.toFixed(2)}</p>
            <p>Total Fees Collected (USDC): ${totalFees.toFixed(2)}</p>
        `);
    });
});

// Fiat callback
app.post("/fiat-callback", (req, res) => {
    const { invoiceId, orderData } = req.body;
    db.run("UPDATE invoices SET status='paid' WHERE id=?", [invoiceId], (err) => {
        if (err) return res.status(500).send("DB error");
        console.log("✅ Fiat payment recorded for invoice", invoiceId);
        res.sendStatus(200);
    });
});

app.use((req, res, next) => {
  res.locals.process = process;
  next();
});

//invoice checkout
app.post("/create-invoice", (req, res) => {
  const { amount, merchantWallet } = req.body;

  if (!amount || !merchantWallet) {
    return res.status(400).send("Missing amount or wallet");
  }

  const expiresAt = Date.now() + 30 * 60 * 1000; // 30 mins

  db.run(
    `INSERT INTO invoices 
     (amount, expected_amount, merchant_wallet, status, expires_at) 
     VALUES (?, ?, ?, 'pending', ?)`,
    [amount, amount, merchantWallet, expiresAt],
    function () {
      res.json({ invoiceId: this.lastID });
    }
  );
});

app.use((req, res, next) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' https://js.paystack.co"
  );
  next();
});

// paystack axios

// Initialize Paystack Payment for NGN
app.post("/paystack/init/:invoiceId", async (req, res) => {
  const invoiceId = req.params.invoiceId;

  // Get invoice from DB
  db.get("SELECT * FROM invoices WHERE id=?", [invoiceId], async (err, invoice) => {
    if (err) return res.status(500).send("DB error");
    if (!invoice) return res.status(404).send("Invoice not found");

    if (!invoice.amount || !invoice.wallet) {
      return res.status(400).send("Invoice amount or wallet invalid");
    }

    const paystackSecret = process.env.PAYSTACK_SECRET_KEY;

    const data = {
      email: invoice.email || "test@stablepay.xyz",   // fallback
      amount: Math.round(invoice.amount * 100),       // NGN to kobo
      currency: "NGN",
      reference: `INV-${invoice.id}-${Date.now()}`,
      callback_url: `https://YOUR_DOMAIN/pay/callback/${invoice.id}`
    };

    try {
      const response = await axios.post(
        "https://api.paystack.co/transaction/initialize",
        data,
        {
          headers: {
            Authorization: `Bearer ${paystackSecret}`,
            "Content-Type": "application/json"
          }
        }
      );

      // Send Paystack authorization URL to client
      res.json({ authorization_url: response.data.data.authorization_url });
    } catch (error) {
      console.error("Paystack init error:", error.response?.data || error.message);
      res.status(500).send("Paystack initialization failed");
    }
  });
});


// Paystack callback
app.get("/pay/callback/:invoiceId", async (req, res) => {
  const invoiceId = req.params.invoiceId;
  const { reference } = req.query; // Paystack sends reference in query

  try {
    const paystackSecret = process.env.PAYSTACK_SECRET_KEY;
    const response = await axios.get(`https://api.paystack.co/transaction/verify/${reference}`, {
      headers: {
        Authorization: `Bearer ${paystackSecret}`
      }
    });

    if (response.data.data.status === "success") {
      db.run("UPDATE invoices SET status='paid' WHERE id=?", [invoiceId]);
      res.send("✅ Payment successful!");
    } else {
      res.send("❌ Payment failed or pending.");
    }
  } catch (err) {
    console.error("Paystack verify error:", err.response?.data || err.message);
    res.send("❌ Payment verification failed.");
  }
});

// Verify payment

app.post('/paystack/verify/:invoiceId', async (req, res) => {
  try {
    const invoiceId = req.params.invoiceId;
    const { reference } = req.body;

    // Call Paystack API to verify the payment
    const response = await axios.get(
      `https://api.paystack.co/transaction/verify/${reference}`,
      { headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` } }
    );

    if (response.data.data.status === 'success') {
      // Mark invoice as paid in your DB
      await Invoice.updateOne({ id: invoiceId }, { status: 'paid' });
      return res.json({ success: true });
    }

    res.json({ success: false, message: 'Payment not verified yet' });

  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/paystack/webhook", bodyParser.raw({ type: "*/*" }), async (req, res) => {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  const hash = crypto.createHmac("sha512", secret).update(req.body).digest("hex");

  if (hash !== req.headers["x-paystack-signature"]) return res.sendStatus(401);

  const event = JSON.parse(req.body.toString());

  if (event.event === "charge.success") {
    const reference = event.data.reference;
    const invoiceId = reference.split("-")[1];

    db.run("UPDATE invoices SET status='paid' WHERE id=?", [invoiceId], (err) => {
      if (err) console.error("DB error:", err);
      else console.log("✅ Invoice marked as paid via webhook", invoiceId);
    });
  }

  res.sendStatus(200);
});


app.post("/paystack/verify/:invoiceId", async (req, res) => {
  const { reference } = req.body;
  const invoiceId = req.params.invoiceId;

  try {
    const response = await axios.get(
      `https://api.paystack.co/transaction/verify/${reference}`,
      {
        headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` },
      }
    );

    const status = response.data.data.status; // pending, success, failed

    if (status === "success") {
      await db.run(
        "UPDATE invoices SET status='paid' WHERE id=?",
        [invoiceId]
      );
      return res.json({ success: true, status });
    }

    // still pending or failed
    return res.json({ success: false, status });

  } catch (err) {
    console.error("Paystack verify error:", err.response?.data || err.message);
    res.status(500).json({ success: false });
  }
});



app.listen(PORT, () => console.log(`🌐 Web server running on port ${PORT}`));
