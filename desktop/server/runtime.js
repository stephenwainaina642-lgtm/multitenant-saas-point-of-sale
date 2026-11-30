"use strict";
// Starts the shop's own server: private PostgreSQL -> migrations -> backend (which also serves the web screens).
const fs = require("fs");
const path = require("path");
const net = require("net");
const { spawn } = require("child_process");
const { Client } = require("pg");
const { migrate, pendingMigrations } = require("./migrate");
const { loadOrCreateSecrets } = require("./secrets");
const { startPostgres, msg } = require("./postgres");
const { createBackup, restoreBackup, backupName, pruneBackups } = require("./backup");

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

  const dbDir = path.join(opts.dataRoot, "db");
  const pg = await startPostgres({ dbDir, port: dbPort, user: DB_USER, password: secrets.dbPassword, log, pgExtra: opts.pgExtra,
    extraFlags: ["-c", "listen_addresses=127.0.0.1", "-c", "timezone=UTC"] });

  let backend = null;
  const stop = async () => {
    if (backend && backend.exitCode === null) { backend.kill(); await new Promise((r) => { backend.once("exit", r); setTimeout(r, 5000); }); }
    try { await pg.stop(); } catch (e) { log("database stop: " + msg(e)); }
  };

  try {
    const admin = new Client({ host: "127.0.0.1", port: dbPort, user: DB_USER, password: secrets.dbPassword, database: "postgres" });
    await admin.connect();
    const has = await admin.query("select 1 from pg_database where datname = $1", [DB_NAME]);
    if (!has.rowCount) await admin.query(`create database ${DB_NAME}`);
    await admin.end();

    const db = new Client({ host: "127.0.0.1", port: dbPort, user: DB_USER, password: secrets.dbPassword, database: DB_NAME });
    await db.connect();
    const migDir = opts.migrationsDir || path.join(opts.backendDir, "prisma", "migrations");
    try {
      // An update that changes the database starts with a safety copy. If the copy cannot be made, nothing is changed.
      const { pending, applied } = await pendingMigrations(db, migDir);
      if (applied > 0 && pending.length > 0) {
        const folder = opts.preUpdateBackupDir || path.join(opts.dataRoot, "backups-before-update");
        log(`update: ${pending.length} database change(s) pending, making a safety backup first`);
        try { fs.mkdirSync(folder, { recursive: true }); await createBackup({ conn: { host: "127.0.0.1", port: dbPort, user: DB_USER, password: secrets.dbPassword, database: DB_NAME }, file: path.join(folder, backupName()), appVersion: opts.appVersion || "", migrationsDir: migDir }); }
        catch (e) { throw new Error("The safety backup before the update could not be made, so the update was NOT applied and your data is unchanged: " + msg(e)); }
      }
      const r = await migrate(db, migDir, log); log(`migrations: ${r.applied} new, ${r.total} total`);
    } finally { await db.end(); }

    const databaseUrl = `postgresql://${DB_USER}:${encodeURIComponent(secrets.dbPassword)}@127.0.0.1:${dbPort}/${DB_NAME}`;
    const startBackend = async () => {
      backend = spawn(opts.nodeBin || process.execPath, [path.join(opts.backendDir, "dist", "server.js")], {
        cwd: opts.backendDir,
        env: {
          ...process.env, ...(opts.nodeEnv || {}),
          NODE_ENV: "production", LOCAL_SERVER: "1", PORT: String(port), STATIC_DIR: opts.staticDir || "",
          DATABASE_URL: databaseUrl, JWT_SECRET: secrets.jwtSecret, INTEGRATIONS_ENCRYPTION_KEY: secrets.integrationsKey, JOBS_TOKEN: secrets.jobsToken,
          OPEN_REGISTRATION: "1",
          // Licence (Phase 7): the public key is in the installer; an empty key means licensing is not switched on.
          LICENCE_PUBLIC_KEY: (opts.licence && opts.licence.publicKey) || "", LICENCE_CHECKIN_URL: (opts.licence && opts.licence.checkInUrl) || "",
          LICENCE_DIR: path.join(opts.dataRoot, "licence"), DEVICE_ID: (opts.licence && opts.licence.deviceId) || "",
        },
        stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
      });
      backend.stdout.on("data", (d) => log("[app] " + String(d).trim()));
      backend.stderr.on("data", (d) => log("[app!] " + String(d).trim()));
      let early = null;
      backend.once("exit", (c) => { early = c; });
      await waitFor(async () => { if (early !== null) throw new Error("the server program stopped (code " + early + ")"); const r = await fetch(`http://127.0.0.1:${port}/api/health/ready`); return r.ok; }, 60000, "The shop server");
    };
    const stopBackend = async () => {
      if (backend && backend.exitCode === null) { backend.kill(); await new Promise((r) => { backend.once("exit", r); setTimeout(r, 8000); }); }
      backend = null;
    };
    await startBackend();
    const conn = { host: "127.0.0.1", port: dbPort, user: DB_USER, password: secrets.dbPassword, database: DB_NAME };
    const migrationsDir = opts.migrationsDir || path.join(opts.backendDir, "prisma", "migrations");
    let busy = false;
    const exclusive = async (fn) => { if (busy) throw new Error("A backup or restore is already running."); busy = true; try { return await fn(); } finally { busy = false; } };

    /** Backup into folder (online, consistent). Returns the file written. */
    const backup = (folder) => exclusive(async () => {
      fs.mkdirSync(folder, { recursive: true });
      const r = await createBackup({ conn, file: path.join(folder, backupName()), appVersion: opts.appVersion || "", migrationsDir });
      try { pruneBackups(folder, opts.keepBackups || 30); } catch (e) { log("prune: " + e.message); }
      return r;
    });
    /** Restore from a backup file: stops the server, swaps the database (old one kept), starts again. */
    const restore = (file) => exclusive(async () => {
      await require("./backup").verifyBackup(file); // fail early, before the tills are interrupted
      await stopBackend();
      try { return await restoreBackup({ conn: { ...conn }, file, liveDb: DB_NAME, migrationsDir, log }); }
      finally { await startBackend(); }
    });
    return { stop, port, dbPort, backup, restore };
  } catch (e) { await stop(); throw new Error(msg(e)); }
}

module.exports = { startServer };
