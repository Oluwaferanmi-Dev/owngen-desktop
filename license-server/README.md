# OwnGen license service

A small Cloudflare Worker with a D1 database. It checks Gumroad license keys, keeps one active PC per key and gives
the desktop app a signed pass (Ed25519) that the app checks offline. It is **not** part of the desktop package
(`build.sh` never copies this folder). Cost on Cloudflare's free plan: $0 (100,000 requests a day, 5 GB of D1).

What it stores, per activation: a SHA-256 hash of the license key (never the key), the app's pseudonymous device ID (a
hash made on the PC), the Gumroad sale ID, the app version and timestamps. No names, e-mail addresses or IP addresses.

## How it works
| Call | What it does |
|---|---|
| `POST /v1/activate {key, device, app}` | Checks the key with Gumroad (`increment_uses_count=false`). Refunded, charged-back or lost-dispute purchases are refused for good. If the key is free, or already on this PC, binds it and returns a pass. Otherwise `in_use`. |
| `POST /v1/refresh {key, device, app}` | The app's weekly recheck. `moved` if the key is no longer bound to this PC, `revoked` after a refund, `invalid_key` if the seller disabled the key. If Gumroad can't be reached: `unavailable`, and the app keeps working. |
| `POST /v1/deactivate {key, device}` | "Settings → Deactivate this PC": frees the key. |
| `GET /v1/health` | `{ok:true}` |

Limits: 20 requests a minute per IP address (Cloudflare rate-limit binding, approximate), and a key can move to a
new PC 5 times in 30 days before support has to help. Multi-seat Gumroad purchases get one PC per seat.

The code is tested in `tests/license.test.cjs` (Node, with a D1 stand-in and a fake Gumroad) and was run locally in
Cloudflare's own runtime with `wrangler dev --local`.

## Status
Deployed on 11 Dec 2026 to the OwnGen Cloudflare account: Worker `owngen-license` at
`https://owngen-license.owngen.workers.dev`, D1 database `owngen-licenses` (id in `wrangler.toml`), signing key `k1`
(generated inside Cloudflare, so **no copy of the private key exists outside it**; to rotate, make `k2`, see below).
`GUMROAD_PRODUCT_ID` is still empty, so activation answers `not_configured` until it is set.
The desktop app's `license-config.json` points here with `"required": false` until the Gumroad product exists.

## Deploy (first time)
You need: a Cloudflare account (free plan is enough), the Gumroad product with **license keys turned on**, and Node 22.
1. `cd license-server`
2. `npx wrangler@4 login`
3. `npx wrangler@4 d1 create owngen-licenses` → copy the `database_id` into `wrangler.toml`.
4. `npx wrangler@4 d1 execute owngen-licenses --remote --file=schema.sql`
5. Put the Gumroad **product ID** (Gumroad → product → Content tab → license key block) into `GUMROAD_PRODUCT_ID` in `wrangler.toml`.
6. Make the signing key, outside the repository:
   `node scripts/make-keys.mjs k1 ~/owngen-signing-k1.json` → it prints the public key, e.g. `{"k1":"…"}`.
7. `npx wrangler@4 secret put LICENSE_SIGNING_KEY < ~/owngen-signing-k1.json`
   Keep a copy of that file in a password manager, then delete it from the disk. **Never commit it or paste it anywhere.**
8. `npx wrangler@4 deploy` → note the URL (`https://owngen-license.<your-subdomain>.workers.dev`, or add a custom domain
   such as `license.owngen.io` in the Cloudflare dashboard).
9. In the desktop repo, `license-config.json`: set `"server"` to that URL, `"publicKeys"` to the printed public key and,
   for builds you sell, `"required": true`. Test builds can keep `"required": false`.
10. Check: `curl https://<url>/v1/health`, then activate the key of a real test purchase (for example one bought with a discount code).

Changing the signing key later: make `k2`, add its public key to `publicKeys` next to `k1`, ship that app version, then
replace the secret. Apps keep working on their old pass meanwhile, and pick up a `k2` pass at their next recheck.

## Support
Find the buyer's purchase in Gumroad (Sales, search by e-mail); its license key is shown with the purchase. Then:
- **Hash of a key** (how the database knows it): `node scripts/key-hash.mjs XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX`
- **Where is it active?**
  `npx wrangler@4 d1 execute owngen-licenses --remote --command "SELECT device, datetime(created_at/1000,'unixepoch') AS since, datetime(last_seen/1000,'unixepoch') AS last_seen, app FROM activations WHERE key_hash='<hash>'"`
- **History:** `… --command "SELECT datetime(at/1000,'unixepoch') AS at, action, device, app FROM events WHERE key_hash='<hash>' ORDER BY at"`
- **Old PC lost or broken — free the key** (the old PC, if it ever comes back online, loses the license at its next check):
  `… --command "DELETE FROM activations WHERE key_hash='<hash>'; INSERT INTO events (at, key_hash, device, action) VALUES (strftime('%s','now')*1000, '<hash>', '-', 'support_release')"`
- **Moved too often this month** (`too_many_moves`) and the buyer is genuine: free the key as above, and
  `… --command "DELETE FROM events WHERE key_hash='<hash>' AND action='activate'"`
- **A dispute was later won, or a refund reversed:** `… --command "DELETE FROM revoked WHERE key_hash='<hash>'"`
- **Block a key** (shared publicly, for example): disable it in Gumroad (the next activation or recheck fails with
  "not found"), or `INSERT INTO revoked (key_hash, reason, at) VALUES ('<hash>', 'support', strftime('%s','now')*1000)`.

## Local development
`npx wrangler@4 dev --local` with a `.dev.vars` file holding `LICENSE_SIGNING_KEY=<private JWK>` (a throwaway key from
`make-keys.mjs`; `.dev.vars` is git-ignored) and `--var GUMROAD_PRODUCT_ID:<id>`. `GUMROAD_API` can point at a fake
Gumroad (`tests/fixtures/license-harness.cjs` runs one).
