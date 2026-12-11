// OwnGen license service: a Cloudflare Worker with a D1 database.
//
// The desktop app sends a Gumroad license key and a pseudonymous device ID (a hash, never the PC's name).
// The service checks the key with Gumroad, keeps at most one active PC per key, and answers with a pass
// signed with Ed25519. The app checks that pass offline with the public key it ships with.
//
//   POST /v1/activate   {key, device, app?}  -> {ok, token, seats}      bind this PC (again, after a reinstall)
//   POST /v1/refresh    {key, device, app?}  -> {ok, token}             re-check: refunds and moves end the license
//   POST /v1/deactivate {key, device}        -> {ok}                    free the key for another PC
//   GET  /v1/health                          -> {ok}
//
// Errors: {ok:false, code, message} with code one of bad_request, invalid_key, revoked, in_use, moved,
// too_many_moves, rate_limited, unavailable, not_configured.
//
// Bindings (wrangler.toml): DB (D1), LIMITER (rate limit, optional); vars GUMROAD_PRODUCT_ID, GUMROAD_API
// (optional, for tests); secret LICENSE_SIGNING_KEY (Ed25519 private key as JWK, with "kid").
// Nothing here stores the license key itself: only a SHA-256 hash of it.

const KEY_RE = /^[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}$/;
const DEVICE_RE = /^[0-9a-f]{64}$/;
const MOVE_WINDOW_DAYS = 30;
const MOVES_PER_WINDOW = 5;     // new PCs per key per 30 days before support has to help
const GUMROAD_TIMEOUT_MS = 10000;

const MESSAGES = {
  bad_request: "The request was not understood.",
  invalid_key: "That license key was not found. Check it against your Gumroad receipt.",
  revoked: "This purchase was refunded or disputed, so the key no longer works.",
  in_use: "This key is already active on another PC. Open OwnGen on that PC and choose Settings → Deactivate this PC, or contact support if that PC is gone.",
  moved: "This key is now active on another PC.",
  too_many_moves: "This key has moved between PCs too often this month. Contact support to move it again.",
  rate_limited: "Too many attempts. Wait a minute and try again.",
  unavailable: "The license service couldn't reach Gumroad. Try again in a few minutes.",
  not_configured: "The license service is not set up yet.",
};

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});
const fail = (code, status, extra = {}) => json({ ok: false, code, message: MESSAGES[code], ...extra }, status);

export function normalizeKey(raw) {
  const k = String(raw || "").toUpperCase().replace(/[\s‐-―]/g, (c) => (/\s/.test(c) ? "" : "-"));
  return KEY_RE.test(k) ? k : null;
}

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function keyHash(key) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(`owngen-license-v1:${key}`)));
}

let signer = null; // { jwk string, key, kid }
async function signingKey(env) {
  const raw = env.LICENSE_SIGNING_KEY;
  if (!raw) return null;
  if (signer?.raw === raw) return signer;
  const jwk = JSON.parse(raw);
  const key = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x, d: jwk.d }, { name: "Ed25519" }, false, ["sign"]);
  signer = { raw, key, kid: String(jwk.kid || "k1") };
  return signer;
}

// A pass for one key on one PC: base64url(payload) + "." + base64url(Ed25519 signature of the first part).
async function issue(env, s, kh, device, seats) {
  const payload = { v: 1, typ: "owngen-license", kid: s.kid, kh: kh.slice(0, 32), dev: device, seats, iat: Math.floor(Date.now() / 1000) };
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, s.key, enc.encode(body));
  return `${body}.${b64url(sig)}`;
}

// Gumroad's license check. Never counts a use: the database decides which PC holds the key.
async function gumroad(env, key) {
  const base = env.GUMROAD_API || "https://api.gumroad.com";
  let r;
  try {
    r = await fetch(`${base}/v2/licenses/verify`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ product_id: env.GUMROAD_PRODUCT_ID, license_key: key, increment_uses_count: "false" }),
      signal: AbortSignal.timeout(GUMROAD_TIMEOUT_MS),
    });
  } catch { return { status: "unavailable" }; }
  let j = null;
  try { j = await r.json(); } catch {}
  if (r.status === 404 || (r.status < 500 && r.status !== 429 && j && j.success === false)) return { status: "invalid" };
  if (!r.ok || !j?.success || !j.purchase) return { status: "unavailable" };
  const p = j.purchase;
  if (p.product_id && p.product_id !== env.GUMROAD_PRODUCT_ID) return { status: "invalid" };
  if (p.refunded || p.chargebacked || (p.disputed && !p.dispute_won)) return { status: "revoked", saleId: p.sale_id || null };
  const seats = p.is_multiseat_license ? Math.max(1, Math.min(Number(p.quantity) || 1, 100)) : 1;
  return { status: "ok", seats, saleId: p.sale_id || null };
}

async function readBody(request) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > 2048) return null;
  const text = await request.text();
  if (text.length > 2048) return null;
  try { const b = JSON.parse(text); return b && typeof b === "object" ? b : null; } catch { return null; }
}

const note = (env, kh, device, action, app) => env.DB.prepare("INSERT INTO events (at, key_hash, device, action, app) VALUES (?, ?, ?, ?, ?)")
  .bind(Date.now(), kh, device, action, app).run();

async function handle(request, env) {
  const url = new URL(request.url);
  if (url.pathname === "/v1/health" && request.method === "GET") return json({ ok: true });
  const route = { "/v1/activate": "activate", "/v1/refresh": "refresh", "/v1/deactivate": "deactivate" }[url.pathname];
  if (!route) return json({ ok: false, code: "not_found" }, 404);
  if (request.method !== "POST") return json({ ok: false, code: "method_not_allowed" }, 405);

  const ip = request.headers.get("cf-connecting-ip") || "local";
  if (env.LIMITER && !(await env.LIMITER.limit({ key: `ip:${ip}` })).success) return fail("rate_limited", 429);

  const body = await readBody(request);
  const key = normalizeKey(body?.key);
  const device = typeof body?.device === "string" && DEVICE_RE.test(body.device) ? body.device : null;
  if (!key || !device) return fail("bad_request", 400);
  const app = typeof body.app === "string" ? body.app.slice(0, 32) : null;
  const kh = await keyHash(key);

  if (route === "deactivate") {
    const r = await env.DB.prepare("DELETE FROM activations WHERE key_hash = ? AND device = ?").bind(kh, device).run();
    if (r.meta?.changes) await note(env, kh, device, "deactivate", app);
    return json({ ok: true });
  }

  const s = await signingKey(env);
  if (!s || !env.GUMROAD_PRODUCT_ID) return fail("not_configured", 503);

  const revokedRow = await env.DB.prepare("SELECT reason FROM revoked WHERE key_hash = ?").bind(kh).first();
  if (revokedRow) {
    await env.DB.prepare("DELETE FROM activations WHERE key_hash = ?").bind(kh).run();
    return fail("revoked", 403);
  }
  const existing = await env.DB.prepare("SELECT device FROM activations WHERE key_hash = ? AND device = ?").bind(kh, device).first();
  if (route === "refresh" && !existing) return fail("moved", 409);

  const g = await gumroad(env, key);
  if (g.status === "unavailable") return fail("unavailable", 503);
  if (g.status === "invalid") {
    if (existing) await env.DB.prepare("DELETE FROM activations WHERE key_hash = ?").bind(kh).run(); // the seller disabled the key
    return fail("invalid_key", 404);
  }
  if (g.status === "revoked") {
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO revoked (key_hash, reason, at) VALUES (?, 'refunded_or_disputed', ?)").bind(kh, Date.now()),
      env.DB.prepare("DELETE FROM activations WHERE key_hash = ?").bind(kh),
    ]);
    await note(env, kh, device, "revoked", app);
    return fail("revoked", 403);
  }

  const now = Date.now();
  if (existing) {
    await env.DB.prepare("UPDATE activations SET last_seen = ?, app = ? WHERE key_hash = ? AND device = ?").bind(now, app, kh, device).run();
    if (route === "activate") await note(env, kh, device, "reactivate", app);
    return json({ ok: true, token: await issue(env, s, kh, device, g.seats), seats: g.seats });
  }

  // A new PC for this key.
  const since = now - MOVE_WINDOW_DAYS * 86400000;
  const moves = await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE key_hash = ? AND action = 'activate' AND at > ?").bind(kh, since).first();
  if ((moves?.n || 0) >= MOVES_PER_WINDOW) return fail("too_many_moves", 429);
  // One statement, so two PCs activating at the same moment cannot both get the last seat.
  const ins = await env.DB.prepare(`INSERT INTO activations (key_hash, device, sale_id, created_at, last_seen, app)
      SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM activations WHERE key_hash = ?) < ?`)
    .bind(kh, device, g.saleId, now, now, app, kh, g.seats).run();
  if (!ins.meta?.changes) return fail("in_use", 409);
  await note(env, kh, device, "activate", app);
  return json({ ok: true, token: await issue(env, s, kh, device, g.seats), seats: g.seats });
}

export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch (e) { console.error("license service error:", e?.message || e); return json({ ok: false, code: "server_error", message: "Something went wrong on the license service." }, 500); }
  },
};
