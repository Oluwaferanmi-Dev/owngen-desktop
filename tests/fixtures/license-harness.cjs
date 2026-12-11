"use strict";
// Runs the real license service (license-server/src/index.js) under Node for tests:
//  - a D1 stand-in on node:sqlite,
//  - a fake Gumroad license API,
//  - an HTTP server that hands requests to the Worker's fetch().
// Also usable from the command line for the e2e test:
//   node tests/fixtures/license-harness.cjs <dir>   -> writes <dir>/license-config.json and <dir>/harness.json, keeps running
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const SCHEMA = fs.readFileSync(path.join(__dirname, "../../license-server/schema.sql"), "utf8");

// The parts of the D1 API the Worker uses: prepare().bind().first()/run()/all(), and batch().
function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
  });
  return {
    raw: db,
    prepare: (sql) => stmt(sql),
    batch: async (list) => { db.exec("BEGIN"); try { const out = []; for (const s of list) out.push(await s.run()); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; } },
  };
}

// Fake Gumroad: keys maps KEY -> purchase overrides, or "disabled".
function fakeGumroad({ productId, keys }) {
  const calls = [];
  const state = { down: false };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const send = (status, j) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
      // Test control: POST /__control {"key": "...", "value": {...} | "disabled" | null} or {"down": true|false}
      if (req.url === "/__control") {
        const c = JSON.parse(body || "{}");
        if ("down" in c) state.down = !!c.down;
        if (c.key) { if (c.value === null) keys.delete(c.key); else keys.set(c.key, c.value); }
        return send(200, { ok: true });
      }
      const p = new URLSearchParams(body);
      calls.push({ path: req.url, product_id: p.get("product_id"), license_key: p.get("license_key"), increment_uses_count: p.get("increment_uses_count") });
      if (state.down) return send(503, { success: false, message: "down" });
      if (req.url !== "/v2/licenses/verify" || p.get("product_id") !== productId) return send(404, { success: false, message: "The product could not be found." });
      const k = keys.get(p.get("license_key"));
      if (!k) return send(404, { success: false, message: "That license does not exist for the provided product." });
      if (k === "disabled") return send(404, { success: false, message: "This license key has been disabled." });
      send(200, { success: true, uses: 0, purchase: { product_id: productId, sale_id: `sale-${p.get("license_key").slice(0, 4)}`, email: "buyer@example.com",
        quantity: 1, is_multiseat_license: false, license_key: p.get("license_key"), refunded: false, disputed: false, dispute_won: false, chargebacked: false, ...k } });
    });
  });
  return { server, calls, state, keys };
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`)));
}

function newKeys(kid = "t1") {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return { privateJwk: JSON.stringify({ ...privateKey.export({ format: "jwk" }), kid }), publicKeys: { [kid]: publicKey.export({ format: "jwk" }).x } };
}

// Starts everything. keys: { KEY: {} | {refunded:true} | "disabled", ... }
async function start({ keys = {}, productId = "prod-test==", limiter = null } = {}) {
  const worker = (await import(path.join(__dirname, "../../license-server/src/index.js"))).default;
  const g = fakeGumroad({ productId, keys: new Map(Object.entries(keys)) });
  const gumroadUrl = await listen(g.server);
  const signing = newKeys();
  const env = { DB: d1(), LIMITER: limiter, GUMROAD_PRODUCT_ID: productId, GUMROAD_API: gumroadUrl, LICENSE_SIGNING_KEY: signing.privateJwk };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks),
    });
    const r = await worker.fetch(request, env);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  const url = await listen(server);
  return {
    url, env, gumroad: g, publicKeys: signing.publicKeys,
    setKey: (k, v) => (v === null ? g.keys.delete(k) : g.keys.set(k, v)),
    async close() { await new Promise((r) => server.close(r)); await new Promise((r) => g.server.close(r)); },
  };
}

module.exports = { start, d1, newKeys };

if (require.main === module) {
  (async () => {
    const dir = process.argv[2];
    fs.mkdirSync(dir, { recursive: true });
    const keys = JSON.parse(process.env.LICENSE_HARNESS_KEYS || "{}");
    const h = await start({ keys });
    fs.writeFileSync(path.join(dir, "license-config.json"), JSON.stringify({ required: true, server: h.url, publicKeys: h.publicKeys, recheckDays: 7 }, null, 2));
    fs.writeFileSync(path.join(dir, "harness.json"), JSON.stringify({ url: h.url, gumroad: h.env.GUMROAD_API }));
    process.stdout.write(`ready ${h.url}\n`);
  })().catch((e) => { console.error(e); process.exit(1); });
}
