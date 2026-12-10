const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { Engine, mapProgress, stageTimes } = require("../lib/engine.cjs");
const png = require("../lib/png.cjs");

const FAKE = path.join(__dirname, "fixtures", "fake-sd-server.cjs");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "og-e-"));
const engines = [];
test.after(() => Promise.all(engines.map((e) => e.stop())));
const track = (e) => { engines.push(e); return e; };
function mk({ env = {}, models } = {}) {
  const dir = tmp();
  const files = models || ["d.gguf", "l.gguf", "v.safetensors"].map((f) => { const p = path.join(dir, f); fs.writeFileSync(p, "x"); return p; });
  const args = ["--diffusion-model", files[0], "--llm", files[1], "--vae", files[2], "--offload-to-cpu"];
  return track(new Engine({ exe: process.execPath, prefixArgs: [FAKE], args, cwd: dir, keyDir: path.join(dir, "keys"), env, pollMs: 20, startupMs: 15000 }));
}
const req = { prompt: "a fox", width: 64, height: 48, steps: 4, seed: 7 };

test("starts on 127.0.0.1 with a key, and refuses requests without it", async () => {
  const e = mk();
  const info = await e.start();
  assert.ok(info.port > 0);
  const res = await fetch(`http://127.0.0.1:${info.port}/sdcpp/v1/capabilities`);
  assert.equal(res.status, 401);
  const keys = fs.readdirSync(e.keyDir).filter((f) => f.endsWith(".key"));
  assert.equal(keys.length, 1);
  assert.equal(fs.readFileSync(e.pidFile, "utf8"), String(info.pid));
  assert.equal(e.args.join(" ").includes(fs.readFileSync(path.join(e.keyDir, keys[0]), "utf8")), false, "key is not on the command line");
  await e.stop();
  assert.deepEqual(fs.readdirSync(e.keyDir), [], "key and pid files removed when the engine stops");
});
test("generates a PNG of the requested size and reports progress in order", async () => {
  const e = mk({ env: { OWNGEN_FAKE_STEP_DELAY: "0.08" } }), events = [];
  const r = await e.generate(req, { onEvent: (ev) => events.push(ev) });
  const img = png.decode(r.png);
  assert.equal(img.width, 64); assert.equal(img.height, 48);
  assert.equal(r.seed, 7);
  const stages = events.map((ev) => ev.stage).filter((s, i, a) => s !== a[i - 1]);
  assert.deepEqual(stages.slice(0, 2), ["starting", "loading"]);
  assert.deepEqual(stages.slice(-2), ["generating", "finishing"]);
  assert.ok(stages.includes("preparing"));
  assert.deepEqual(events.filter((ev) => ev.stage === "generating").at(-1), { event: "progress", stage: "generating", step: 4, total: 4 });
  // the model stays loaded: the second image skips "loading"
  const ev2 = [];
  await e.generate(req, { onEvent: (ev) => ev2.push(ev) });
  assert.equal(ev2.some((ev) => ev.stage === "loading"), false);
  await e.stop();
});
test("same seed gives identical images; different seeds differ", async () => {
  const e = mk();
  const a = await e.generate(req), b = await e.generate(req), c = await e.generate({ ...req, seed: 8 });
  assert.ok(a.png.equals(b.png));
  assert.ok(!a.png.equals(c.png));
  await e.stop();
});
test("cancel stops the job and the engine stays usable", async () => {
  const e = mk({ env: { OWNGEN_FAKE_STEP_DELAY: "0.05" } });
  const p = e.generate({ ...req, steps: 30 }, { onEvent: (ev) => { if (ev.stage === "generating" && ev.step === 1) e.cancel(); } });
  await assert.rejects(p, (err) => err.code === "cancelled");
  assert.equal(e.busy, false);
  const r = await e.generate(req);
  assert.ok(png.isPng(r.png));
  await e.stop();
});
test("cancel before the job is submitted also cancels", async () => {
  const e = mk({ env: { OWNGEN_FAKE_STEP_DELAY: "0.05" } });
  const p = e.generate({ ...req, steps: 30 });
  e.cancel();
  await assert.rejects(p, (err) => err.code === "cancelled");
  await e.stop();
});
test("out-of-memory failures are explained", async () => {
  const e = mk();
  await assert.rejects(e.generate({ ...req, prompt: "__oom__ big" }), (err) => err.code === "out_of_memory" && /smaller size/.test(err.message));
  assert.equal(e.lastError.code, "out_of_memory");
  const r = await e.generate(req);
  assert.ok(r.png.length > 0, "still works after an OOM");
  await e.stop();
});
test("an earlier out-of-memory message does not explain a later crash", async () => {
  const e = mk();
  await assert.rejects(e.generate({ ...req, prompt: "__oom__" }), (err) => err.code === "out_of_memory");
  await assert.rejects(e.generate({ ...req, prompt: "__crash__" }), (err) => err.code === "worker_crashed");
  await e.stop();
});
test("other job failures carry the engine's message", async () => {
  const e = mk();
  await assert.rejects(e.generate({ ...req, prompt: "__fail__" }), (err) => err.code === "generation_failed" && /something odd/.test(err.message));
  await e.stop();
});
test("a crash mid-image is reported, and the next image restarts the engine", async () => {
  const e = mk();
  await e.start();
  const pid = e.info.pid;
  await assert.rejects(e.generate({ ...req, prompt: "__crash__" }), (err) => err.code === "worker_crashed");
  const r = await e.generate(req);
  assert.ok(png.isPng(r.png));
  assert.notEqual(e.info.pid, pid);
  await e.stop();
});
test("missing model files are reported as needing repair", async () => {
  const e = mk({ models: ["/nonexistent/d.gguf", "/nonexistent/l.gguf", "/nonexistent/v.safetensors"] });
  await assert.rejects(e.generate(req), (err) => err.code === "model_invalid" && /Repair/.test(err.message));
  await e.stop();
});
test("a missing engine executable is reported as needing repair", async () => {
  const e = new Engine({ exe: path.join(tmp(), "sd-server.exe"), keyDir: tmp() });
  await assert.rejects(e.start(), (err) => err.code === "engine_missing");
});
test("an engine that exits during startup is reported", async () => {
  const dir = tmp();
  const script = path.join(dir, "die.cjs");
  fs.writeFileSync(script, "console.log('CUDA driver version is insufficient for CUDA runtime version'); process.exit(1);");
  const e = new Engine({ exe: process.execPath, prefixArgs: [script], keyDir: path.join(dir, "k") });
  await assert.rejects(e.start(), (err) => err.code === "driver" && /NVIDIA driver/.test(err.message));
});
test("an engine that never answers times out", async () => {
  const dir = tmp();
  const script = path.join(dir, "hang.cjs");
  fs.writeFileSync(script, "setInterval(() => {}, 1000);");
  const e = new Engine({ exe: process.execPath, prefixArgs: [script], keyDir: path.join(dir, "k"), startupMs: 800 });
  await assert.rejects(e.start(), (err) => err.code === "startup_timeout");
  await e.stop();
});
test("retries on another port if the chosen one is taken", async () => {
  // Occupy ports by wrapping the fake: the first launch reports a bind failure.
  const dir = tmp();
  const marker = path.join(dir, "first");
  const wrapper = path.join(dir, "wrap.cjs");
  fs.writeFileSync(wrapper, `const fs=require("fs");if(!fs.existsSync(${JSON.stringify(marker)})){fs.writeFileSync(${JSON.stringify(marker)},"");console.log("[E] failed to bind 127.0.0.1: EADDRINUSE");process.exit(1);}require(${JSON.stringify(FAKE)});`);
  const e = new Engine({ exe: process.execPath, prefixArgs: [wrapper], keyDir: path.join(dir, "k"), pollMs: 20 });
  const info = await e.start();
  assert.ok(info.port > 0);
  await e.stop();
});
test("only one image at a time", async () => {
  const e = mk({ env: { OWNGEN_FAKE_STEP_DELAY: "0.02" } });
  const first = e.generate(req);
  await assert.rejects(e.generate(req), (err) => err.code === "busy");
  await first;
  await e.stop();
});
test("changing the model arguments restarts the engine", async () => {
  const e = mk();
  await e.start();
  const pid = e.info.pid;
  await e.configure([...e.args]);
  assert.equal(e.info.pid, pid, "same arguments: no restart");
  await e.configure([...e.args, "--extra"]);
  assert.equal(e.info, null);
  await e.start();
  assert.notEqual(e.info.pid, pid);
  await e.stop();
});
test("a leftover engine from a crashed session is stopped before starting a new one", async () => {
  const a = mk();
  const info = await a.start();
  const b = track(new Engine({ ...a, exe: process.execPath, prefixArgs: [FAKE], args: a.args, keyDir: a.keyDir, pollMs: 20 }));
  b.child = null;
  // Pretend the app crashed: a's process is still running and its pid file is still there.
  a.child.removeAllListeners("close");
  a.child = null;
  await b.start();
  await new Promise((r) => setTimeout(r, 300));
  assert.throws(() => process.kill(info.pid, 0), /ESRCH/, "old engine process is gone");
  assert.notEqual(b.info.pid, info.pid);
  await b.stop();
});
test("maps sd-server progress stages", () => {
  assert.deepEqual(mapProgress({ stage: "sampling", completed: 3, total: 8 }), { event: "progress", stage: "generating", step: 3, total: 8 });
  assert.deepEqual(mapProgress({ stage: "loading", completed: 10, total: 400 }), { event: "progress", stage: "loading", step: 10, total: 400 });
  assert.deepEqual(mapProgress({ stage: "loading", completed: 400, total: 400 }), { event: "stage", stage: "generating" }, "loaded, waiting for the first step");
  assert.deepEqual(mapProgress({ stage: "vae_decode" }), { event: "stage", stage: "finishing" });
  assert.equal(mapProgress({ stage: "something_new" }), null);
  assert.equal(mapProgress(null), null);
});

test("stageTimes reads per-stage seconds from the engine output, using the last of each", () => {
  const out = [
    "[I] encode_prompt completed in 7.39 s --- executor.cpp:249",
    "[I] sample completed in 56.73 s --- executor.cpp:249",
    "[I] vae_decode completed in 3.60 s --- executor.cpp:249",
    "[I] encode_prompt completed in 1.11 ms --- executor.cpp:249",
    "[I] sample completed in 31.32 s --- executor.cpp:249",
  ].join("\n");
  assert.deepEqual(stageTimes(out), { prompt: 0.0, sampling: 31.32, decode: 3.6 });
  assert.deepEqual(stageTimes(""), { prompt: null, sampling: null, decode: null });
  assert.deepEqual(stageTimes(undefined), { prompt: null, sampling: null, decode: null });
});
