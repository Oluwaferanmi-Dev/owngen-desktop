"use strict";
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const harness = require("./fixtures/license-harness.cjs");
const { License, normalizeKey, keyHash, deviceFrom, machineId, verifyToken } = require("../lib/license.cjs");

const KEY = "1A2B3C4D-5E6F7A8B-9C0D1E2F-3A4B5C6D";
const KEY2 = "AAAAAAAA-BBBBBBBB-CCCCCCCC-DDDDDDDD";
const DEV_A = deviceFrom("pc-a"), DEV_B = deviceFrom("pc-b"), DEV_C = deviceFrom("pc-c");
const open = [];
after(async () => { for (const h of open) await h.close(); });
async function start(keys = { [KEY]: {} }, opts = {}) { const h = await harness.start({ keys, ...opts }); open.push(h); return h; }
const post = async (h, route, body) => {
  const r = await fetch(`${h.url}/v1/${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "og-lic-"));
// Stand-in for safeStorage: reversible, but the key is not readable in the file.
const protect = { available: true, encrypt: (s) => Buffer.from([...s].reverse().join("")).toString("base64"), decrypt: (b) => [...Buffer.from(b, "base64").toString()].reverse().join("") };
function lic(h, dir, extra = {}) {
  return new License({ config: { required: true, server: h.url, publicKeys: h.publicKeys, recheckDays: 7 }, file: path.join(dir, "license.json"),
    deviceFile: path.join(dir, "device-id"), fetch: (...a) => fetch(...a), protect, appVersion: "0.6.0", deviceOverride: "pc-a", ...extra });
}

// ---- the license service ----

test("service: activation checks the key with Gumroad without counting a use, and returns a signed pass for this PC", async () => {
  const h = await start();
  const r = await post(h, "activate", { key: KEY.toLowerCase(), device: DEV_A, app: "0.6.0" });
  assert.equal(r.status, 200);
  assert.equal(r.ok, true);
  const p = verifyToken(r.token, h.publicKeys);
  assert.equal(p.dev, DEV_A);
  assert.equal(p.kh, keyHash(KEY).slice(0, 32));
  assert.deepEqual(h.gumroad.calls.at(-1), { path: "/v2/licenses/verify", product_id: "prod-test==", license_key: KEY, increment_uses_count: "false" });
  assert.equal(verifyToken(r.token, harness.newKeys().publicKeys), null, "a pass only verifies with the service's own key");
});

test("service: one PC per key; the same PC can activate again; deactivating frees the key", async () => {
  const h = await start();
  assert.equal((await post(h, "activate", { key: KEY, device: DEV_A })).ok, true);
  assert.equal((await post(h, "activate", { key: KEY, device: DEV_A })).ok, true, "reinstalling on the same PC works");
  const b = await post(h, "activate", { key: KEY, device: DEV_B });
  assert.equal(b.status, 409);
  assert.equal(b.code, "in_use");
  assert.match(b.message, /Deactivate this PC/);
  assert.equal((await post(h, "deactivate", { key: KEY, device: DEV_A })).ok, true);
  assert.equal((await post(h, "activate", { key: KEY, device: DEV_B })).ok, true);
  const a = await post(h, "refresh", { key: KEY, device: DEV_A });
  assert.equal(a.code, "moved");
  assert.equal((await post(h, "refresh", { key: KEY, device: DEV_B })).ok, true);
});

test("service: refunds and disputes end the license and stay ended", async () => {
  const h = await start({ [KEY]: {}, [KEY2]: {} });
  assert.equal((await post(h, "activate", { key: KEY, device: DEV_A })).ok, true);
  h.setKey(KEY, { refunded: true });
  const r = await post(h, "refresh", { key: KEY, device: DEV_A });
  assert.equal(r.status, 403);
  assert.equal(r.code, "revoked");
  h.setKey(KEY, {});
  assert.equal((await post(h, "activate", { key: KEY, device: DEV_B })).code, "revoked", "a refunded key stays refused");
  h.setKey(KEY2, { disputed: true, dispute_won: false });
  assert.equal((await post(h, "activate", { key: KEY2, device: DEV_A })).code, "revoked");
  const k3 = "11111111-22222222-33333333-44444444";
  h.setKey(k3, { disputed: true, dispute_won: true });
  assert.equal((await post(h, "activate", { key: k3, device: DEV_A })).ok, true, "a dispute the seller won is fine");
  h.setKey(k3, { chargebacked: true });
  assert.equal((await post(h, "refresh", { key: k3, device: DEV_A })).code, "revoked");
});

test("service: unknown, disabled and malformed keys; Gumroad down; not set up", async () => {
  const h = await start();
  assert.equal((await post(h, "activate", { key: KEY2, device: DEV_A })).code, "invalid_key");
  assert.equal((await post(h, "activate", { key: "not-a-key", device: DEV_A })).code, "bad_request");
  assert.equal((await post(h, "activate", { key: KEY, device: "PC-NAME" })).code, "bad_request");
  assert.equal((await post(h, "activate", { key: KEY, device: DEV_A })).ok, true);
  h.gumroad.state.down = true;
  const down = await post(h, "refresh", { key: KEY, device: DEV_A });
  assert.equal(down.status, 503);
  assert.equal(down.code, "unavailable");
  h.gumroad.state.down = false;
  h.setKey(KEY, "disabled");
  assert.equal((await post(h, "refresh", { key: KEY, device: DEV_A })).code, "invalid_key", "a key the seller disabled stops working");
  h.setKey(KEY, {});
  assert.equal((await post(h, "refresh", { key: KEY, device: DEV_A })).code, "moved", "its activation was removed");
  const off = await start({ [KEY]: {} }, { productId: "" });
  assert.equal((await post(off, "activate", { key: KEY, device: DEV_A })).code, "not_configured");
  assert.equal((await fetch(`${h.url}/v1/health`)).status, 200);
  assert.equal((await fetch(`${h.url}/v1/activate`)).status, 405);
});

test("service: a key can move to a new PC 5 times in 30 days, then support has to help", async () => {
  const h = await start();
  for (let i = 0; i < 5; i++) {
    const d = deviceFrom(`pc-${i}`);
    assert.equal((await post(h, "activate", { key: KEY, device: d })).ok, true, `move ${i + 1}`);
    assert.equal((await post(h, "deactivate", { key: KEY, device: d })).ok, true);
  }
  const r = await post(h, "activate", { key: KEY, device: DEV_C });
  assert.equal(r.status, 429);
  assert.equal(r.code, "too_many_moves");
});

test("service: two PCs activating at the same moment cannot both get the seat; multi-seat keys get their seats", async () => {
  const h = await start({ [KEY]: {}, [KEY2]: { is_multiseat_license: true, quantity: 2 } });
  const both = await Promise.all([post(h, "activate", { key: KEY, device: DEV_A }), post(h, "activate", { key: KEY, device: DEV_B })]);
  assert.deepEqual(both.map((r) => r.ok).sort(), [false, true]);
  assert.equal((await post(h, "activate", { key: KEY2, device: DEV_A })).seats, 2);
  assert.equal((await post(h, "activate", { key: KEY2, device: DEV_B })).ok, true);
  assert.equal((await post(h, "activate", { key: KEY2, device: DEV_C })).code, "in_use");
});

test("service: the database never holds a license key, only its hash; rate limits answer 429", async () => {
  const h = await start({ [KEY]: {} }, { limiter: { n: 0, async limit() { return { success: ++this.n <= 3 }; } } });
  await post(h, "activate", { key: KEY, device: DEV_A });
  await post(h, "deactivate", { key: KEY, device: DEV_A });
  await post(h, "activate", { key: KEY, device: DEV_A });
  const dump = JSON.stringify(["activations", "revoked", "events"].map((t) => h.env.DB.raw.prepare(`SELECT * FROM ${t}`).all()));
  assert.ok(dump.includes(keyHash(KEY)));
  assert.ok(!dump.toUpperCase().includes(KEY.slice(0, 8)), "no part of the key is stored");
  const limited = await post(h, "activate", { key: KEY, device: DEV_A });
  assert.equal(limited.status, 429);
  assert.equal(limited.code, "rate_limited");
});

// ---- the app side ----

test("app: activation stores an encrypted key and a pass; the next start works offline", async () => {
  const h = await start();
  const dir = tmp();
  const l = lic(h, dir);
  await l.load();
  assert.equal(l.allowed, false);
  await assert.rejects(l.activate("12345"), (e) => e.code === "bad_format");
  const v = await l.activate(` ${KEY.toLowerCase()} `);
  assert.equal(v.active, true);
  assert.equal(v.keyHint, "3C4D".replace("3C4D", KEY.slice(-4)));
  const file = fs.readFileSync(path.join(dir, "license.json"), "utf8");
  assert.ok(!file.includes(KEY) && !file.toUpperCase().includes(KEY.slice(0, 8)), "the key is not readable in license.json");
  // A new start with the service unreachable.
  const offline = lic({ ...h, url: "http://127.0.0.1:9" }, dir);
  assert.equal((await offline.load()).active, true);
  assert.equal(offline.allowed, true);
  assert.equal(await offline.recheck({ force: true }), false, "offline: the license stays");
  assert.equal(offline.active, true);
  assert.match(offline.diagnostics(), /^required true · active · activated \d{4}-\d\d-\d\d · checked \d{4}-\d\d-\d\d$/);
  assert.ok(!offline.diagnostics().includes(KEY.slice(-4)));
});

test("app: a copied data folder does not work on another PC; a tampered pass does not verify", async () => {
  const h = await start();
  const dir = tmp();
  await lic(h, dir).activate(KEY);
  const other = lic(h, dir, { deviceOverride: "pc-b" });
  const v = await other.load();
  assert.equal(v.active, false);
  assert.equal(v.problem, "copied");
  assert.equal(v.savedKey, KEY, "the key is offered again so activating here is one click");
  const dir2 = tmp();
  await lic(h, dir2).activate(KEY);
  const f = path.join(dir2, "license.json");
  const data = JSON.parse(fs.readFileSync(f, "utf8"));
  const [body, sig] = data.token.split(".");
  const payload = JSON.parse(Buffer.from(body, "base64url"));
  data.token = `${Buffer.from(JSON.stringify({ ...payload, seats: 9 })).toString("base64url")}.${sig}`;
  fs.writeFileSync(f, JSON.stringify(data));
  assert.equal((await lic(h, dir2).load()).active, false);
});

test("app: the weekly recheck ends the license after a refund or a move, and keeps it when the service is down", async () => {
  const h = await start({ [KEY]: {}, [KEY2]: {} });
  let now = Date.now();
  const dir = tmp();
  const l = lic(h, dir, { now: () => now });
  await l.load();
  await l.activate(KEY);
  const calls = () => h.gumroad.calls.length;
  const before = calls();
  assert.equal(await l.recheck(), false);
  assert.equal(calls(), before, "not due yet: no network");
  now += 8 * 86400000;
  h.gumroad.state.down = true;
  assert.equal(await l.recheck(), false);
  assert.equal(l.active, true, "service trouble never locks anyone out");
  h.gumroad.state.down = false;
  const tried = calls();
  assert.equal(await l.recheck(), false);
  assert.equal(calls(), tried, "after a failed try it waits a few hours");
  now += 7 * 3600000;
  assert.equal(await l.recheck(), false);
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, "license.json"), "utf8")).checkedAt === now);
  now += 8 * 86400000;
  h.setKey(KEY, { refunded: true });
  assert.equal(await l.recheck(), true);
  assert.equal(l.active, false);
  assert.equal(l.view().problem, "revoked");
  assert.equal(l.view().savedKey, null);
  assert.match(l.view().message, /refunded/);

  // Support frees a key whose PC is gone; when the old PC comes back online it loses the license.
  const dirB = tmp();
  const b = lic(h, dirB, { deviceOverride: "pc-b", now: () => now });
  await b.load();
  await b.activate(KEY2);
  await h.env.DB.prepare("DELETE FROM activations WHERE key_hash = ?").bind(keyHash(KEY2)).run();
  now += 8 * 86400000;
  assert.equal(await b.recheck(), true);
  assert.equal(b.view().problem, "moved");
  assert.equal(b.view().savedKey, KEY2);
});

test("app: deactivate frees the key for another PC, and needs the internet", async () => {
  const h = await start();
  const a = lic(h, tmp());
  await a.load();
  await a.activate(KEY);
  const b = lic(h, tmp(), { deviceOverride: "pc-b" });
  await b.load();
  await assert.rejects(b.activate(KEY), (e) => e.code === "in_use" && /Deactivate this PC/.test(e.message));
  const offline = lic({ ...h, url: "http://127.0.0.1:9" }, path.dirname(a.file));
  await offline.load();
  await assert.rejects(offline.deactivate(), (e) => e.code === "deactivate_offline");
  assert.equal(offline.active, true);
  assert.equal((await a.deactivate()).active, false);
  assert.equal((await b.activate(KEY)).active, true);
});

test("app: licensing switched off (test builds) allows everything", async () => {
  const l = new License({ config: { required: false }, file: path.join(tmp(), "license.json"), deviceFile: path.join(tmp(), "d"), deviceOverride: "x" });
  await l.load();
  assert.equal(l.allowed, true);
  assert.equal(l.view().configured, false);
  await assert.rejects(l.activate(KEY), (e) => e.code === "not_configured");
});

test("device ID: hashed from Windows' MachineGuid, never the GUID itself", async () => {
  const out = "\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    0f8fad5b-d9cb-469f-a165-70867728950e\r\n\r\n";
  const id = await machineId({ platform: "win32", exec: async (cmd, args) => (cmd === "reg" && args.includes("MachineGuid") ? out : "") });
  assert.equal(id, "0f8fad5b-d9cb-469f-a165-70867728950e");
  assert.equal(await machineId({ platform: "win32", exec: async () => "" }), null);
  assert.match(deviceFrom(id), /^[0-9a-f]{64}$/);
  assert.equal(deviceFrom(id.toUpperCase()), deviceFrom(id));
  // Without a machine ID, a random one is kept in the data folder.
  const dir = tmp();
  const mk = () => new License({ config: { required: true }, file: path.join(dir, "license.json"), deviceFile: path.join(dir, "device-id"), machine: async () => null });
  const a = mk(); await a.load();
  const b = mk(); await b.load();
  assert.equal(a.device, b.device);
  assert.equal(normalizeKey("1a2b3c4d–5e6f7a8b–9c0d1e2f–3a4b5c6d"), KEY, "dashes from a word processor are fine");
});
