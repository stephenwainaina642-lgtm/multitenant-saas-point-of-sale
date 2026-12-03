"use strict";
// Developer check of backup + restore. Usage: node server/backup-selftest.js <scratchDir> [--root-ok]
const path = require("path");
const fs = require("fs");
const { Client } = require("pg");
const { startServer } = require("./runtime");
const { verifyBackup } = require("./backup");

(async () => {
  const dataRoot = path.resolve(process.argv[2]);
  const repo = path.resolve(__dirname, "..", "..");
  const s = await startServer({ dataRoot, backendDir: path.join(repo, "backend"), staticDir: path.join(repo, "frontend", "dist"), port: 5056, dbPort: 54356, log: () => {},
    pgExtra: process.argv.includes("--root-ok") ? { createPostgresUser: true } : {} });
  const post = async (p, body) => (await fetch(`http://127.0.0.1:5056${p}`, { method: "POST", headers: { "content-type": "application/json", "x-auth-mode": "bearer" }, body: JSON.stringify(body) })).status;
  const login = (e) => post("/api/auth/login", { email: e, password: "Selftest-Pass-123" });
  const reg = (n) => post("/api/auth/register", { name: "O", email: `${n}@bk.example`, password: "Selftest-Pass-123", businessName: `Shop ${n}`, businessType: "retail", acceptTerms: true });
  const ok = []; const check = (name, cond) => { ok.push(cond); console.log((cond ? "PASS " : "FAIL ") + name); };

  check("register one", (await reg("one")) === 201);
  const folder = path.join(dataRoot, "backups");
  const b1 = await s.backup(folder);
  check("backup file written", fs.existsSync(b1.file) && b1.bytes > 500);
  check("backup verifies", (await verifyBackup(b1.file)).tables.length > 10);
  check("register two (after the backup)", (await reg("two")) === 201);

  // a damaged copy must be refused and change nothing
  const bad = path.join(folder, "bad.nxb"); const buf = fs.readFileSync(b1.file); buf[Math.floor(buf.length / 2)] ^= 0xff; fs.writeFileSync(bad, buf);
  let refused = false; try { await s.restore(bad); } catch { refused = true; }
  check("damaged backup refused", refused);
  check("two still exists after refused restore", (await login("two@bk.example")) === 200);

  const r = await s.restore(b1.file);
  check("restore returns kept old database", /before_restore/.test(r.previousDatabase));
  check("one exists after restore", (await login("one@bk.example")) === 200);
  check("two (made after backup) is gone from the live data", (await login("two@bk.example")) !== 200);
  check("new sign-ups still get fresh ids after restore (sequences reset)", (await reg("three")) === 201);
  const c = new Client({ host: "127.0.0.1", port: 54356, user: "nexapos", password: JSON.parse(fs.readFileSync(path.join(dataRoot, "server-secrets.json"))).dbPassword, database: "postgres" });
  await c.connect();
  const dbs = (await c.query("select datname from pg_database")).rows.map((x) => x.datname);
  await c.end();
  check("old database kept, not dropped", dbs.includes(r.previousDatabase));
  await s.stop();
  console.log(ok.every(Boolean) ? "BACKUP SELFTEST PASSED" : "BACKUP SELFTEST FAILED");
  process.exit(ok.every(Boolean) ? 0 : 1);
})().catch((e) => { console.error("BACKUP SELFTEST FAILED:", e); process.exit(1); });
