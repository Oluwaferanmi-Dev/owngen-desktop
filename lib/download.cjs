// Resumable file download with SHA-256 verification.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

class DownloadError extends Error {
  constructor(message, { retry = true } = {}) { super(message); this.retry = retry; }
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); reject(new DownloadError("Cancelled", { retry: false })); }, { once: true });
});

async function hashFile(file) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function attempt(url, dest, { size, sha256, signal }, set) {
  const part = dest + ".part";
  let have = 0;
  try { have = fs.statSync(part).size; } catch {}
  if (have > size) { fs.rmSync(part); have = 0; }
  const hash = crypto.createHash("sha256");
  set(have);
  if (have > 0) for await (const chunk of fs.createReadStream(part)) hash.update(chunk);
  if (have < size) {
    const res = await fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {}, signal, redirect: "follow" });
    if (res.status === 416) { fs.rmSync(part, { force: true }); throw new DownloadError("Server rejected resume; restarting"); }
    if (res.status === 200 && have > 0) { // server ignored Range
      fs.rmSync(part, { force: true }); set(0); throw new DownloadError("Server does not support resume; restarting");
    }
    if (res.status !== 200 && res.status !== 206) {
      throw new DownloadError(`Download failed (HTTP ${res.status})`, { retry: res.status >= 500 || res.status === 429 });
    }
    const out = fs.createWriteStream(part, { flags: have ? "a" : "w" });
    try {
      for await (const chunk of res.body) {
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
        have += chunk.length;
        set(have);
      }
    } finally {
      await new Promise((r) => out.end(r));
    }
  }
  const finalSize = fs.statSync(part).size;
  if (finalSize !== size) throw new DownloadError(`Incomplete download (${finalSize} of ${size} bytes)`);
  if (hash.digest("hex") !== sha256) {
    fs.rmSync(part, { force: true });
    set(0);
    throw new DownloadError("Downloaded file failed its integrity check; retrying");
  }
  fs.renameSync(part, dest);
}

// onBytes receives deltas (negative when progress is rolled back).
async function downloadFile(url, dest, opts) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let counted = 0;
  const set = (n) => { if (n !== counted) { opts.onBytes(n - counted); counted = n; } };
  const retries = opts.retries ?? 4;
  let lastError;
  for (let i = 0; i <= retries; i++) {
    try {
      return await attempt(url, dest, opts, set);
    } catch (err) {
      if (opts.signal?.aborted) throw new DownloadError("Cancelled", { retry: false });
      lastError = err instanceof DownloadError ? err : new DownloadError(`Could not reach the download server${err.cause?.code ? ` (${err.cause.code})` : ""}`);
      if (err instanceof DownloadError && !err.retry) throw err;
      if (i < retries) await sleep(opts.backoffMs ?? 1500 * (i + 1), opts.signal);
    }
  }
  throw lastError;
}

module.exports = { downloadFile, hashFile, DownloadError };
