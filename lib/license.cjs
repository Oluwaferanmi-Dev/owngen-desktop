"use strict";
// License activation for OwnGen (Gumroad key, one active PC per key).
//
// Activation sends the key and a pseudonymous device ID to the OwnGen license service (license-server/), which
// checks the key with Gumroad and answers with a pass signed with Ed25519. The pass is stored here and checked
// offline at every start with the public key in license-config.json, so OwnGen works without internet after
// activation. When online it rechecks about once a week: a refund, a dispute or a move to another PC ends the
// license on this PC. A failed recheck (offline, service down) changes nothing.
//
// The device ID is a SHA-256 hash of Windows' MachineGuid (or a random ID kept in the data folder if that cannot
// be read), so the service never sees the PC's name or the GUID itself. The key is stored encrypted with
// Electron's safeStorage (Windows DPAPI, tied to the Windows user) and never written to the log.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");

const KEY_RE = /^[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}$/;
const RETRY_MS = 6 * 3600 * 1000;      // after a failed recheck (offline, service down), try again this much later
const TIMEOUT_MS = 20000;

const MESSAGES = {
  bad_format: "That doesn’t look like a license key. It has four groups of 8 letters and numbers, like 1A2B3C4D-5E6F7A8B-9C0D1E2F-3A4B5C6D.",
  invalid_key: "That license key wasn’t found. Copy it from your Gumroad receipt or Library and try again.",
  in_use: "This key is already active on another PC. On that PC, open Settings → Deactivate this PC. If that PC is gone, contact support with your Gumroad receipt.",
  revoked: "This purchase was refunded or disputed, so the key no longer works.",
  moved: "Your key was moved to another PC, so OwnGen is no longer activated on this one.",
  copied: "OwnGen was activated on a different PC. Activate it again on this one.",
  reactivate: "Enter your license key again to activate OwnGen on this PC.",
  too_many_moves: "This key has moved between PCs too often this month. Contact support to move it again.",
  rate_limited: "Too many attempts. Wait a minute and try again.",
  offline: "OwnGen couldn’t reach the license service. Check your internet connection and try again.",
  unavailable: "The license service isn’t available right now. Try again in a few minutes.",
  not_configured: "Activation isn’t set up in this version of OwnGen.",
  deactivate_offline: "Connect to the internet to deactivate, so your key is freed for another PC.",
};
// What a recheck answer means for this PC: these end the license here; anything else keeps it.
const ENDS_LICENCE = new Set(["revoked", "moved", "invalid_key"]);

class LicenseError extends Error {
  constructor(code, message) { super(message || MESSAGES[code] || MESSAGES.unavailable); this.code = code; }
}

function normalizeKey(raw) {
  const k = String(raw || "").toUpperCase().replace(/\s+/g, "").replace(/[‐-―]/g, "-");
  return KEY_RE.test(k) ? k : null;
}
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const keyHash = (key) => sha256(`owngen-license-v1:${key}`);
const deviceFrom = (raw) => sha256(`owngen-device-v1:${String(raw).trim().toLowerCase()}`);

function run(cmd, args) {
  return new Promise((resolve) => execFile(cmd, args, { windowsHide: true, timeout: 10000 }, (err, out) => resolve(err ? "" : String(out))));
}

// The OS's own ID for this installation of Windows (or Linux/macOS, for development). null if it can't be read.
async function machineId({ platform = process.platform, exec = run, readFile = fs.readFileSync } = {}) {
  try {
    if (platform === "win32") {
      const out = await exec("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid", "/reg:64"]);
      return out.match(/MachineGuid\s+REG_SZ\s+([0-9a-f-]{36})/i)?.[1] || null;
    }
    if (platform === "darwin") return (await exec("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"])).match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1] || null;
    for (const f of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
      try { const id = String(readFile(f, "utf8")).trim(); if (id) return id; } catch {}
    }
  } catch {}
  return null;
}

// Checks a pass offline. Returns its payload, or null if it is not a valid pass signed by one of publicKeys.
function verifyToken(token, publicKeys) {
  try {
    const [body, sig, extra] = String(token || "").split(".");
    if (!body || !sig || extra !== undefined) return null;
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    const x = publicKeys?.[payload.kid];
    if (!x || payload.v !== 1 || payload.typ !== "owngen-license") return null;
    const key = crypto.createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" });
    return crypto.verify(null, Buffer.from(body), key, Buffer.from(sig, "base64url")) ? payload : null;
  } catch { return null; }
}

class License {
  // config: {required, server, publicKeys, recheckDays}; file: path of license.json; deviceFile: fallback device ID;
  // protect: {available, encrypt(str) -> str, decrypt(str) -> str}; fetch: fetch-compatible function.
  constructor({ config, file, deviceFile, fetch, protect, log, appVersion = "", now = Date.now, machine = machineId, deviceOverride = null }) {
    Object.assign(this, { config: config || {}, file, deviceFile, fetchFn: fetch, protect, log, appVersion, now, machine, deviceOverride });
    this.data = null;      // what license.json holds
    this.device = null;
    this.problem = null;   // code of the last reason this PC lost or could not use its license
    this.checking = null;
  }

  get required() { return !!this.config.required; }
  get configured() { return !!(this.config.server && this.config.publicKeys && Object.keys(this.config.publicKeys).length); }

  async #deviceId() {
    if (this.deviceOverride) return deviceFrom(this.deviceOverride);
    const id = await this.machine();
    if (id) return deviceFrom(id);
    try { const saved = fs.readFileSync(this.deviceFile, "utf8").trim(); if (/^[0-9a-f]{64}$/.test(saved)) return saved; } catch {}
    const fresh = crypto.randomBytes(32).toString("hex");
    try { fs.mkdirSync(path.dirname(this.deviceFile), { recursive: true }); fs.writeFileSync(this.deviceFile, fresh); } catch {}
    return fresh;
  }

  #save() {
    const tmp = `${this.file}.tmp`;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  #storeKey(key) {
    return this.protect?.available ? { enc: "safe", data: this.protect.encrypt(key) } : { enc: "plain", data: key };
  }
  #readKey() {
    const k = this.data?.key;
    try { return !k ? null : k.enc === "safe" ? (this.protect?.available ? normalizeKey(this.protect.decrypt(k.data)) : null) : normalizeKey(k.data); }
    catch { return null; }
  }

  // Reads license.json and checks the pass against this PC. Call once at start.
  async load() {
    this.device = await this.#deviceId();
    try { this.data = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { this.data = null; }
    this.problem = this.data?.problem || null;
    if (this.data?.token && !this.#passOk()) {
      // A pass made for another PC (the data folder was copied), or one that can no longer be checked here
      // (the key can't be decrypted, or OwnGen now trusts a different signing key).
      const p = verifyToken(this.data.token, this.config.publicKeys);
      const otherPc = !!p && p.dev !== this.device;
      this.log?.warn(`license: the saved activation is not valid on this PC (${otherPc ? "made for another PC" : "cannot be checked"})`);
      this.data = { ...this.data, token: null, problem: otherPc ? "copied" : "reactivate" };
      this.problem = this.data.problem;
      this.#save();
    }
    return this.view();
  }

  #passOk() {
    const p = verifyToken(this.data?.token, this.config.publicKeys);
    const key = this.#readKey();
    return !!(p && key && p.dev === this.device && p.kh === keyHash(key).slice(0, p.kh.length) && p.kh.length >= 32);
  }

  get active() { return !!this.data?.token && this.#passOk(); }
  get allowed() { return !this.required || this.active; }

  view() {
    const key = this.#readKey();
    return {
      required: this.required,
      configured: this.configured,
      active: this.active,
      keyHint: key ? key.slice(-4) : null,
      savedKey: !this.active && key && this.problem !== "revoked" ? key : null,   // to prefill the activation screen after a move
      activatedAt: this.data?.activatedAt || null,
      checkedAt: this.data?.checkedAt || null,
      problem: this.problem,
      message: this.problem ? MESSAGES[this.problem] || null : null,
    };
  }

  // One line for Copy diagnostics: no key, no device ID.
  diagnostics() {
    const day = (t) => (t ? new Date(t).toISOString().slice(0, 10) : "never");
    return `required ${this.required} · ${this.active ? "active" : "not active"} · activated ${day(this.data?.activatedAt)} · checked ${day(this.data?.checkedAt)}${this.problem ? ` · ${this.problem}` : ""}`;
  }

  async #call(route, key) {
    if (!this.configured) throw new LicenseError("not_configured");
    if (!this.device) this.device = await this.#deviceId();
    let r;
    try {
      r = await this.fetchFn(`${this.config.server.replace(/\/+$/, "")}/v1/${route}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ key, device: this.device, app: this.appVersion }), signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch { throw new LicenseError("offline"); }
    let j = null;
    try { j = await r.json(); } catch {}
    if (!j || typeof j !== "object") throw new LicenseError("unavailable");
    if (!j.ok) throw new LicenseError(MESSAGES[j.code] ? j.code : "unavailable");
    return j;
  }

  async activate(raw) {
    const key = normalizeKey(raw);
    if (!key) throw new LicenseError("bad_format");
    const j = await this.#call("activate", key);
    const p = verifyToken(j.token, this.config.publicKeys);
    if (!p || p.dev !== this.device || p.kh !== keyHash(key).slice(0, p.kh.length)) throw new LicenseError("unavailable", "The license service sent a pass this version of OwnGen can’t check. Update OwnGen and try again.");
    const now = this.now();
    this.data = { v: 1, token: j.token, key: this.#storeKey(key), activatedAt: now, checkedAt: now, problem: null };
    this.problem = null;
    this.#save();
    this.log?.info(`license: activated on this PC (key …${key.slice(-4)})`);
    return this.view();
  }

  async deactivate() {
    const key = this.#readKey();
    if (key && this.configured) {
      try { await this.#call("deactivate", key); }
      catch (e) { throw e.code === "offline" ? new LicenseError("deactivate_offline") : e; }
    }
    this.data = { v: 1, token: null, key: null, activatedAt: null, checkedAt: null, problem: null };
    this.problem = null;
    this.#save();
    this.log?.info("license: deactivated on this PC");
    return this.view();
  }

  // Asks the service again when the last check is older than recheckDays (or force). Returns true if this PC lost
  // its license. Never throws: offline or a service problem just means "try again later".
  recheck({ force = false } = {}) {
    if (this.checking) return this.checking;
    this.checking = this.#recheck(force).finally(() => { this.checking = null; });
    return this.checking;
  }

  async #recheck(force) {
    if (!this.active || !this.configured) return false;
    const now = this.now();
    const due = (this.data.checkedAt || 0) + (this.config.recheckDays ?? 7) * 86400000;
    if (!force && (now < due || now < (this.data.lastAttempt || 0) + RETRY_MS)) return false;
    const key = this.#readKey();
    try {
      const j = await this.#call("refresh", key);
      const p = verifyToken(j.token, this.config.publicKeys);
      if (p && p.dev === this.device) this.data = { ...this.data, token: j.token, checkedAt: now, lastAttempt: now };
      else this.data = { ...this.data, lastAttempt: now };
      this.#save();
      return false;
    } catch (e) {
      if (!ENDS_LICENCE.has(e.code)) {
        this.log?.info(`license: recheck postponed (${e.code})`);
        this.data = { ...this.data, lastAttempt: now };
        this.#save();
        return false;
      }
      this.log?.warn(`license: this PC is no longer activated (${e.code})`);
      this.data = { ...this.data, token: null, key: e.code === "moved" ? this.data.key : null, problem: e.code, lastAttempt: now };
      this.problem = e.code;
      this.#save();
      return true;
    }
  }
}

module.exports = { License, LicenseError, normalizeKey, keyHash, deviceFrom, machineId, verifyToken, MESSAGES };
