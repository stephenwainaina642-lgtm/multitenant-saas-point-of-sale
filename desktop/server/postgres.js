"use strict";
// Starts and stops the shop's private PostgreSQL.
// On Windows it goes through PostgreSQL's own pg_ctl tool: pg_ctl drops administrator rights safely, so the
// database also starts for a Windows account that is an administrator (starting postgres.exe directly is refused).
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const msg = (e) => String((e && e.message) || e || "unknown error");
const run = (file, args, timeout) => new Promise((resolve) => {
  execFile(file, args, { timeout, windowsHide: true }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, out: String(stdout) + String(stderr), err }));
});

async function binaries() {
  const plat = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "darwin" : "linux";
  return import(`@embedded-postgres/${plat}-${process.arch === "arm64" ? "arm64" : "x64"}`);
}

/** opts: dbDir, port, user, password, log, extraFlags (array of "-c x=y" pairs) , pgExtra */
async function startPostgres(opts) {
  const log = opts.log || (() => {});
  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const pg = new EmbeddedPostgres({
    databaseDir: opts.dbDir, user: opts.user, password: opts.password, port: opts.port, persistent: true,
    initdbFlags: ["-E", "UTF8"], // never the old Windows code page: names with accents or other scripts must be stored correctly
    postgresFlags: opts.extraFlags || [],
    onLog: (m) => log("[db] " + String(m).trim()), onError: (m) => log("[db!] " + String(m).trim()),
    ...(opts.pgExtra || {}),
  });
  if (!fs.existsSync(path.join(opts.dbDir, "PG_VERSION"))) { log("creating the database folder"); await pg.initialise(); }

  const usePgCtl = process.platform === "win32" || process.env.NEXAPOS_PGCTL === "1";
  if (!usePgCtl) {
    try { await Promise.race([pg.start(), new Promise((_, rej) => setTimeout(() => rej(new Error("The database did not start within 90 seconds.")), 90_000))]); }
    catch (e) { try { await pg.stop(); } catch { /* ignore */ } throw new Error("The database could not start: " + msg(e)); }
    return { stop: async () => { await pg.stop(); } };
  }

  const bins = await binaries();
  const ctl = process.platform === "win32" && !/\.exe$/i.test(bins.pg_ctl) ? bins.pg_ctl + ".exe" : bins.pg_ctl; // the Windows package may or may not include .exe
  const base = ["-D", opts.dbDir];
  const logfile = path.join(path.dirname(opts.dbDir), "postgres.log");
  // A copy left running by a crash would block the new one: shut it down cleanly first.
  const st = await run(ctl, [...base, "status"], 20_000);
  if (st.code === 0) { log("an earlier database copy was still running: stopping it"); await run(ctl, [...base, "-m", "fast", "-w", "-t", "60", "stop"], 80_000); }
  const options = ["-p", String(opts.port), ...(opts.extraFlags || [])].join(" ");
  const r = await run(ctl, [...base, "-o", options, "-l", logfile, "-w", "-t", "90", "start"], 120_000);
  if (r.code !== 0) {
    let tail = ""; try { tail = fs.readFileSync(logfile, "utf8").split(/\r?\n/).filter(Boolean).slice(-6).join(" | "); } catch { /* no log */ }
    throw new Error("The database could not start: " + (r.out.trim() || msg(r.err)) + (tail ? " (" + tail + ")" : ""));
  }
  return { stop: async () => { const s = await run(ctl, [...base, "-m", "fast", "-w", "-t", "60", "stop"], 80_000); if (s.code !== 0) throw new Error(s.out.trim() || "stop failed"); } };
}
module.exports = { startPostgres, msg };
