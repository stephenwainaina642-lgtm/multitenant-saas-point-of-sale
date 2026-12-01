"use strict";
// Writes latest.yml next to an installer: the small file installed apps read to learn the newest version and to check the
// download (sha512) before installing. Usage: node build/make-latest-yml.js <installer.exe> <version>
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function latestYml(file, version, now = new Date()) {
  const bytes = fs.readFileSync(file);
  const sha512 = crypto.createHash("sha512").update(bytes).digest("base64");
  const name = path.basename(file);
  return [
    `version: ${version}`, "files:", `  - url: ${name}`, `    sha512: ${sha512}`, `    size: ${bytes.length}`,
    `path: ${name}`, `sha512: ${sha512}`, `releaseDate: '${now.toISOString()}'`, "",
  ].join("\n");
}

if (require.main === module) {
  const [file, version] = process.argv.slice(2);
  if (!file || !/^\d+\.\d+\.\d+$/.test(version || "")) { console.error("usage: make-latest-yml.js <installer.exe> <x.y.z>"); process.exit(1); }
  fs.writeFileSync(path.join(path.dirname(file), "latest.yml"), latestYml(file, version));
  console.log("wrote latest.yml for " + path.basename(file));
}
module.exports = { latestYml };
