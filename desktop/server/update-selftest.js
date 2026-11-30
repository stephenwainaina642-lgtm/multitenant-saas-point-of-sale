"use strict";
// Developer check: an "update" (new migrations on an existing database) makes a safety backup first, and a failing
// backup stops the update with the data untouched. Usage: node server/update-selftest.js <scratchDir> [--root-ok]
const path = require("path"); const fs = require("fs");
const { startServer } = require("./runtime");
(async () => {
  const dataRoot = path.resolve(process.argv[2]);
  const repo = path.resolve(__dirname, "..", "..");
  const full = path.join(repo, "backend", "prisma", "migrations");
  const old = path.join(dataRoot, "..", "old-migrations-" + Date.now());
  fs.mkdirSync(old, { recursive: true });
  const all = fs.readdirSync(full, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  for (const n of all.slice(0, -2)) fs.cpSync(path.join(full, n), path.join(old, n), { recursive: true });
  const logs = []; const ok = []; const check = (n, c) => { ok.push(c); console.log((c ? "PASS " : "FAIL ") + n); };
  const base = { dataRoot, backendDir: path.join(repo, "backend"), staticDir: path.join(repo, "frontend", "dist"), port: 5057, dbPort: 54357, log: (m) => logs.push(m),
    pgExtra: process.argv.includes("--root-ok") ? { createPostgresUser: true } : {} };
  let s = await startServer({ ...base, migrationsDir: old }); // "version 1"
  check("fresh install makes no safety backup", !fs.existsSync(path.join(dataRoot, "backups-before-update")));
  await s.stop();
  s = await startServer(base); // "version 2" brings 2 more database changes
  const dir = path.join(dataRoot, "backups-before-update");
  check("update made a safety backup first", fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith(".nxb")));
  check("then applied the 2 new changes", logs.some((l) => /migrations: 2 new/.test(l)));
  await s.stop();
  const before = fs.readdirSync(dir).length;
  s = await startServer(base);
  check("restart with nothing new makes no extra backup", fs.readdirSync(dir).length === before);
  await s.stop();
  // a backup that cannot be written must stop the update
  fs.rmSync(path.join(dataRoot, "db"), { recursive: true, force: true }); fs.rmSync(path.join(dataRoot, "server-secrets.json"), { force: true });
  fs.rmSync(dir, { recursive: true, force: true });
  s = await startServer({ ...base, migrationsDir: old }); await s.stop();
  fs.writeFileSync(dir, "this is a file, so the backup folder cannot be created");
  let refused = ""; try { (await startServer(base)).stop(); } catch (e) { refused = e.message; }
  check("failed safety backup stops the update", /NOT applied/.test(refused));
  console.log(ok.every(Boolean) ? "UPDATE SELFTEST PASSED" : "UPDATE SELFTEST FAILED");
  process.exit(ok.every(Boolean) ? 0 : 1);
})().catch((e) => { console.error("UPDATE SELFTEST FAILED:", e); process.exit(1); });
