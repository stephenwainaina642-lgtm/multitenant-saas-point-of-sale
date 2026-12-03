"use strict";
// Developer check: starts the whole offline server in a scratch folder, signs a business up through the
// API, restarts, and confirms the data survived. Usage: node server/selftest.js <scratchDir> [--root-ok]
const path = require("path");
const fs = require("fs");
const { startServer } = require("./runtime");

(async () => {
  const dataRoot = path.resolve(process.argv[2] || "./.selftest-data");
  const repo = path.resolve(__dirname, "..", "..");
  const opts = { dataRoot, backendDir: process.env.STAGE ? path.join(repo, "desktop", "stage", "backend") : path.join(repo, "backend"), staticDir: process.env.STAGE ? path.join(repo, "desktop", "stage", "web") : path.join(repo, "frontend", "dist"), port: 5055, dbPort: 54355, log: (m) => console.log(m),
    pgExtra: process.argv.includes("--root-ok") ? { createPostgresUser: true } : {} };
  const call = async (p, init) => { const r = await fetch(`http://127.0.0.1:5055${p}`, init); return { status: r.status, text: await r.text(), headers: r.headers }; };

  let s = await startServer(opts);
  console.log("started 1");
  const home = await call("/");
  console.log("GET / ->", home.status, /<div id="root"/.test(home.text) ? "web app html" : "NOT html");
  const email = "owner@selftest.example";
  const reg = await call("/api/auth/register", { method: "POST", headers: { "content-type": "application/json", "x-auth-mode": "bearer" },
    body: JSON.stringify({ name: "Owner", email, password: "Selftest-Pass-123", businessName: "Self Test Shop", businessType: "retail", acceptTerms: true }) });
  console.log("register ->", reg.status);
  await s.stop();
  console.log("stopped 1");

  s = await startServer(opts);
  const login = await call("/api/auth/login", { method: "POST", headers: { "content-type": "application/json", "x-auth-mode": "bearer" }, body: JSON.stringify({ email, password: "Selftest-Pass-123" }) });
  console.log("login after restart ->", login.status);
  await s.stop();
  console.log(reg.status === 201 && login.status === 200 && home.status === 200 ? "SELFTEST PASSED" : "SELFTEST FAILED");
  process.exit(reg.status === 201 && login.status === 200 ? 0 : 1);
})().catch((e) => { console.error("SELFTEST FAILED:", e.message); process.exit(1); });
