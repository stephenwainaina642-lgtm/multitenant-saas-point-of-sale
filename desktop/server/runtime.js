"use strict";
// Starts the shop's own server: private PostgreSQL -> migrations -> backend (which also serves the web screens).
const fs = require("fs");
const path = require("path");
const net = require("net");
const { spawn } = require("child_process");
const { Client } = require("pg");
const { migrate } = require("./migrate");
const { loadOrCreateSecrets } = require("./secrets");

const DB_NAME = "nexapos";
const DB_USER = "nexapos";

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer().once("error", () => resolve(false)).once("listening", () => s.close(() => resolve(true)));
    s.listen(port, "127.0.0.1");
  });
}

async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { try { if (await fn()) return; } catch (e) { last = e; } await new Promise((r) => setTimeout(r, 400)); }
  throw new Error(`${what} did not start in time${last ? ": " + last.message : ""}`);
}

/**
 * opts: dataRoot, backendDir (has dist/, node_modules/, prisma/migrations), staticDir, port (web, default 5000),
 *       dbPort (default 54329), nodeBin + nodeEnv (how to run the backend), log, pgExtra (embedded-postgres options)
 * Returns { stop, port, dbPort }.
 */
async function startServer(opts) {
  const log = opts.log || (() => {});
  const port = opts.port || 5000;
  const dbPort = opts.dbPort || 54329;
  const secrets = loadOrCreateSecrets(opts.dataRoot);

  if (!(await portFree(port))) throw new Error(`Port ${port} is already in use. Close the other program (or another copy of nexaPOS) and try again.`);

  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const dbDir = path.join(opts.dataRoot, "db");
  const pg = new EmbeddedPostgres({
    databaseDir: dbDir, user: DB_USER, password: secrets.dbPassword, port: dbPort, persistent: true,
    postgresFlags: ["-c", "listen_addresses=127.0.0.1", "-c", "timezone=UTC"],
    onLog: (m) => log("[db] " + String(m).trim()), onError: (m) => log("[db!] " + String(m).trim()),
    ...(opts.pgExtra || {}),
  });
  if (!fs.existsSync(path.join(dbDir, "PG_VERSION"))) { log("creating the database folder"); await pg.initialise(); }
  await pg.start();

  let backend = null;
  const stop = async () => {
    if (backend && backend.exitCode === null) { backend.kill(); await new Promise((r) => { backend.once("exit", r); setTimeout(r, 5000); }); }
    try { await pg.stop(); } catch (e) { log("database stop: " + e.message); }
  };

  try {
    const admin = new Client({ host: "127.0.0.1", port: dbPort, user: DB_USER, password: secrets.dbPassword, database: "postgres" });
    await admin.connect();
    const has = await admin.query("select 1 from pg_database where datname = $1", [DB_NAME]);
    if (!has.rowCount) await admin.query(`create database ${DB_NAME}`);
    await admin.end();

    const db = new Client({ host: "127.0.0.1", port: dbPort, user: DB_USER, password: secrets.dbPassword, database: DB_NAME });
    await db.connect();
    try { const r = await migrate(db, path.join(opts.backendDir, "prisma", "migrations"), log); log(`migrations: ${r.applied} new, ${r.total} total`); }
    finally { await db.end(); }

    const databaseUrl = `postgresql://${DB_USER}:${encodeURIComponent(secrets.dbPassword)}@127.0.0.1:${dbPort}/${DB_NAME}`;
    backend = spawn(opts.nodeBin || process.execPath, [path.join(opts.backendDir, "dist", "server.js")], {
      cwd: opts.backendDir,
      env: {
        ...process.env, ...(opts.nodeEnv || {}),
        NODE_ENV: "production", LOCAL_SERVER: "1", PORT: String(port), STATIC_DIR: opts.staticDir || "",
        DATABASE_URL: databaseUrl, JWT_SECRET: secrets.jwtSecret, INTEGRATIONS_ENCRYPTION_KEY: secrets.integrationsKey, JOBS_TOKEN: secrets.jobsToken,
        OPEN_REGISTRATION: "1",
      },
      stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    backend.stdout.on("data", (d) => log("[app] " + String(d).trim()));
    backend.stderr.on("data", (d) => log("[app!] " + String(d).trim()));
    let early = null;
    backend.once("exit", (c) => { early = c; });
    await waitFor(async () => { if (early !== null) throw new Error("the server program stopped (code " + early + ")"); const r = await fetch(`http://127.0.0.1:${port}/api/health/ready`); return r.ok; }, 60000, "The shop server");
    return { stop, port, dbPort };
  } catch (e) { await stop(); throw e; }
}

module.exports = { startServer };
