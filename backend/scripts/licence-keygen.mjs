// Makes the key pair that signs nexaPOS licence files. Run it ONCE, on your own computer:
//   node scripts/licence-keygen.mjs
// Put the PRIVATE line in Render as LICENSE_SIGNING_KEY. Never paste it in chat, e-mail or the repository.
// The PUBLIC line is not secret: it goes inside the installer so it can check licence files.
import crypto from "node:crypto";
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
console.log("\nPRIVATE key (secret, server only). Set as LICENSE_SIGNING_KEY:\n");
console.log(privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"));
console.log("\nPUBLIC key (safe to share, goes in the installer):\n");
console.log(publicKey.export({ type: "spki", format: "der" }).toString("base64"));
console.log("\nKeep a safe copy of the private key. If it is lost, no new licences can be signed that old installers accept. If it leaks, anyone can make licences.\n");
