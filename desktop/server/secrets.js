"use strict";
// Secrets for an offline install are generated on the PC at first start and kept in the data folder.
// They are never shown, never sent anywhere and never put in the installer.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function loadOrCreateSecrets(dataRoot) {
  const file = path.join(dataRoot, "server-secrets.json");
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* first start */ }
  fs.mkdirSync(dataRoot, { recursive: true });
  const secrets = {
    jwtSecret: crypto.randomBytes(48).toString("hex"),
    dbPassword: crypto.randomBytes(24).toString("hex"),
    integrationsKey: crypto.randomBytes(32).toString("hex"),
    jobsToken: crypto.randomBytes(24).toString("hex"),
  };
  fs.writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
  return secrets;
}
module.exports = { loadOrCreateSecrets };
