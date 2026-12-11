// Prints the hash the license service stores for a key, to find it in the database.
//   node scripts/key-hash.mjs XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX
import { keyHash, normalizeKey } from "../src/index.js";

const key = normalizeKey(process.argv[2]);
if (!key) { console.error("That does not look like a Gumroad license key."); process.exit(2); }
console.log(await keyHash(key));
