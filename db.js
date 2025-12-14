import sqlite3 from "sqlite3";

const db = new sqlite3.Database("./stablepay.db", (err) => {
  if (err) {
    console.error("❌ Failed to connect to SQLite:", err.message);
  } else {
    console.log("✅ Connected to SQLite database");
  }
});

export default db;
