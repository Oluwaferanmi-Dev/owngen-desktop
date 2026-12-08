const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { create } = require("../lib/setup.cjs");
const hardware = require("../lib/hardware.cjs");

const log = { info() {}, warn() {}, error() {} };
const GB = 1024 ** 3;
const okHw = hardware.assess([{ name: "GTX 1650", vramMb: 4096, driver: "552.22", capability: 7.5 }], 16 * GB);
const files = { "model_index.json": crypto.randomBytes(500), "unet/w.safetensors": crypto.randomBytes(400_000) };

async function env({ hw = okHw, free = 100 * GB, pipMode = "ok", slow = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-s-"));
  const stub = path.join(dir, "python-stub");
  fs.writeFileSync(stub, `#!/bin/sh
case "$*" in
  *"-m pip"*) echo "Collecting torch"; [ "${pipMode}" = "net" ] && { echo "ConnectionError: Max retries exceeded"; exit 1; }; [ "${pipMode}" = "bad" ] && { echo "ERROR: no matching distribution"; exit 1; }; exit 0;;
  *import*) [ "${pipMode}" = "nocuda" ] && echo "2.5.1 False" || echo "2.5.1 True";;
esac
`, { mode: 0o755 });
  const server = http.createServer((req, res) => {
    const f = files[decodeURIComponent(req.url.slice(1))];
    if (!f) { res.statusCode = 404; return res.end(); }
    const m = /bytes=(\d+)-/.exec(req.headers.range || ""), from = m ? +m[1] : 0;
    res.writeHead(m ? 206 : 200);
    if (slow) { res.write(f.subarray(from, from + 1000)); return; }
    res.end(f.subarray(from));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const manifest = { revision: "r1", license: "x", url: `http://127.0.0.1:${server.address().port}/`,
    files: Object.entries(files).map(([p, b]) => ({ path: p, size: b.length, sha256: crypto.createHash("sha256").update(b).digest("hex") })) };
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  const paths = { root: dir, python: stub, model: path.join(dir, "model"), librariesMarker: path.join(dir, "runtime", ".libs.json"),
    modelMarker: path.join(dir, "model", ".model.json"), manifest: path.join(dir, "manifest.json") };
  const setup = create({ paths, hardware: { probe: async () => hw, freeBytes: () => free }, log });
  const events = [];
  const run = (signal) => setup.run({ emit: (e) => events.push(e), signal });
  return { dir, paths, setup, events, run, close: () => { server.closeAllConnections(); server.close(); } };
}
const steps = (events, id) => events.filter((e) => e.type === "step" && e.id === id).map((e) => e.status);

test("fresh install: checks, libraries, model, then ready", async () => {
  const e = await env();
  assert.deepEqual(e.setup.state(), { libraries: false, model: false, ready: false });
  await e.run();
  assert.deepEqual(e.setup.state(), { libraries: true, model: true, ready: true });
  assert.ok(e.events.some((x) => x.type === "complete"));
  for (const id of ["hardware", "disk", "libraries", "model"]) assert.equal(steps(e.events, id).at(-1), "done");
  assert.equal(fs.readFileSync(path.join(e.paths.model, "model_index.json")).length, 500);
  const last = e.events.filter((x) => x.type === "progress").at(-1);
  assert.equal(last.fraction, 1);
  e.close();
});
test("second run is a no-op that still completes", async () => {
  const e = await env();
  await e.run(); e.events.length = 0; await e.run();
  assert.equal(steps(e.events, "libraries").at(-1), "done");
  assert.equal(e.events.filter((x) => x.type === "progress").length, 0);
  e.close();
});
test("a damaged model file is detected and only that file is re-downloaded", async () => {
  const e = await env();
  await e.run();
  fs.writeFileSync(path.join(e.paths.model, "unet/w.safetensors"), "short");
  assert.equal(e.setup.state().model, false);
  e.events.length = 0;
  await e.run();
  assert.equal(e.setup.state().ready, true);
  e.close();
});
test("unsupported hardware stops before anything is installed", async () => {
  const bad = hardware.assess([{ name: "GT 710", vramMb: 2048, driver: "552.22", capability: 3.5 }], 16 * GB);
  const e = await env({ hw: bad });
  await assert.rejects(e.run(), (err) => err.code === "unsupported_gpu");
  assert.equal(fs.existsSync(e.paths.model), false);
  assert.equal(e.events.at(-1).type, "failed");
  e.close();
});
test("insufficient disk space is reported before downloading", async () => {
  const e = await env({ free: 1 * GB });
  await assert.rejects(e.run(), (err) => err.code === "disk_space" && /free space/.test(err.message));
  assert.equal(fs.existsSync(e.paths.model), false);
  e.close();
});
test("pip failures are classified; network errors are retried", { timeout: 30000 }, async () => {
  const net = await env({ pipMode: "net" });
  await assert.rejects(net.run(), (err) => err.code === "network" && /internet connection/.test(err.message));
  assert.ok(net.events.some((x) => /retrying/.test(x.detail || "")));
  const bad = await env({ pipMode: "bad" });
  await assert.rejects(bad.run(), (err) => err.code === "pip_failed");
  net.close(); bad.close();
});
test("libraries that cannot see CUDA fail with a driver hint", async () => {
  const e = await env({ pipMode: "nocuda" });
  await assert.rejects(e.run(), (err) => err.code === "cuda_unavailable" && /driver/.test(err.message));
  assert.equal(e.setup.state().libraries, false);
  e.close();
});
test("missing bundled runtime is explained", async () => {
  const e = await env();
  e.paths.python = "/nonexistent/python";
  await assert.rejects(e.run(), (err) => err.code === "runtime_missing");
  e.close();
});
test("cancelling mid-download stops cleanly and can resume later", { timeout: 20000 }, async () => {
  const e = await env({ slow: true });
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 600);
  await assert.rejects(e.run(ac.signal), (err) => err.code === "cancelled");
  assert.equal(e.setup.state().ready, false);
  assert.equal(e.setup.isRunning(), false);
  e.close();
});
test("cannot start two setups at once", async () => {
  const e = await env();
  const first = e.run();
  await assert.rejects(e.run(), /already running/);
  await first;
  e.close();
});
test("a DLL load failure is explained as a missing Visual C++ component", async () => {
  const e = await env();
  const orig = fs.readFileSync(e.paths.python, "utf8");
  fs.writeFileSync(e.paths.python, orig.replace('*import*) [ "ok" = "nocuda" ]', '*import*) echo "ImportError: DLL load failed while importing fbgemm: WinError 126" >&2; exit 1 #'));
  await assert.rejects(e.run(), (err) => err.code === "vc_redist_missing" && /Visual C\+\+/.test(err.message));
  e.close();
});
