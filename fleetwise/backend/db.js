// Connect to the database. A published site uses a PostgreSQL server; a computer without one
// uses PGlite, a small PostgreSQL that saves into backend/data.
const fs = require("node:fs");
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, ".env"), quiet: true });

const usesServer = Boolean(process.env.DATABASE_URL || process.env.DB_NAME);
// Hosting services erase local files, so a published site must never save there.
if (process.env.NODE_ENV === "production" && !usesServer) {
  throw new Error("Set DATABASE_URL to your PostgreSQL database before publishing Fleetwise.");
}

let pool = null;
let local = null;

async function openDatabase() {
  const tables = fs.readFileSync(path.join(__dirname, "tables.sql"), "utf8");
  if (usesServer) {
    const { Pool } = require("pg");
    pool = new Pool({
      ...(process.env.DATABASE_URL
        ? { connectionString: process.env.DATABASE_URL }
        : {
          host: process.env.DB_HOST || "127.0.0.1",
          port: Number(process.env.DB_PORT || 5432),
          database: process.env.DB_NAME,
          user: process.env.DB_USER,
          password: process.env.DB_PASSWORD,
        }),
      max: 10,
      connectionTimeoutMillis: 10000,
    });
    // A dropped idle connection is replaced automatically, so it should not stop the server.
    pool.on("error", (error) => console.error("Database connection lost:", error.message));
    await pool.query(tables);
  } else {
    const { PGlite } = await import("@electric-sql/pglite");
    const folder = process.env.FLEETWISE_DATA || path.join(__dirname, "data");
    fs.mkdirSync(folder, { recursive: true });
    local = await PGlite.create(folder);
    await local.exec(tables);
  }
}

// Values are always passed separately so typed text is never treated as SQL code.
async function query(text, values = []) {
  return (await (pool || local).query(text, values)).rows;
}

// Run several changes together: either all of them are saved or none are.
async function transaction(work) {
  if (local) return local.transaction((client) => work(async (text, values = []) => (await client.query(text, values)).rows));
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(async (text, values = []) => (await client.query(text, values)).rows);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function closeDatabase() {
  await (pool ? pool.end() : local?.close());
}

module.exports = { openDatabase, closeDatabase, query, transaction };
