// Makes a new Ed25519 key pair for signing license passes.
//   node scripts/make-keys.mjs <kid> <private-key-file>
// Writes the private key (JWK with "kid") to <private-key-file> with owner-only permissions and prints the
// public part for license-config.json. Upload the private key with
//   npx wrangler@4 secret put LICENSE_SIGNING_KEY < <private-key-file>
// then delete the file or keep it somewhere safe (a password manager), never in the repository.
import { generateKeyPairSync } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";

const [kid, out] = process.argv.slice(2);
if (!/^[a-z0-9-]{1,16}$/.test(kid || "") || !out) {
  console.error("usage: node scripts/make-keys.mjs <kid, e.g. k1> <private-key-file>");
  process.exit(2);
}
if (existsSync(out)) { console.error(`${out} already exists; not overwriting it.`); process.exit(2); }
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const priv = privateKey.export({ format: "jwk" });
writeFileSync(out, JSON.stringify({ ...priv, kid }), { mode: 0o600 });
console.log(`Private key written to ${out}.`);
console.log("Add this to license-config.json -> publicKeys:");
console.log(JSON.stringify({ [kid]: publicKey.export({ format: "jwk" }).x }));
