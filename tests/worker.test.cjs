const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EngineWorker } = require("../lib/worker.cjs");

const engine = path.join(__dirname, "..", "engine.py");
const mk = (env = {}) => new EngineWorker({ python: "python3", engine, cwd: os.tmpdir(), env: { OWNGEN_FAKE_ENGINE: "1", ...env } });
const out = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "og-w-")), "x.png");
const ok = { prompt: "a fox", width: 512, height: 512, steps: 5, guidance: 7, seed: 7, negative: "" };

test("reports ready with GPU info and VRAM limits", async () => {
  const w = mk();
  const info = await w.start();
  assert.equal(info.cuda, true);
  assert.equal(info.limits.tier, "low");
  w.stop();
});
test("generates a PNG, streams progress, returns the seed", async () => {
  const w = mk(), file = out(), events = [];
  const r = await w.generate(ok, file, (e) => events.push(e));
  assert.equal(r.seed, 7);
  assert.equal(fs.readFileSync(file).subarray(1, 4).toString(), "PNG");
  assert.deepEqual(events.filter((e) => e.event === "progress").map((e) => e.step).slice(-1), [5]);
  assert.ok(events.some((e) => e.stage === "generating"));
  assert.equal(fs.existsSync(file + ".part"), false);
  w.stop();
});
test("random seed is chosen when none is given and is reported", async () => {
  const w = mk();
  const r = await w.generate({ ...ok, seed: null }, out());
  assert.ok(Number.isInteger(r.seed) && r.seed >= 0);
  w.stop();
});
test("same seed gives identical output", async () => {
  const w = mk(), a = out(), b = out();
  await w.generate(ok, a); await w.generate(ok, b);
  assert.ok(fs.readFileSync(a).equals(fs.readFileSync(b)));
  w.stop();
});
test("cancel stops generation, leaves no file, and the worker stays usable", async () => {
  const w = mk({ OWNGEN_FAKE_STEP_DELAY: "0.05" }), file = out();
  const p = w.generate({ ...ok, steps: 60 }, file, (e) => { if (e.event === "progress" && e.step === 1) w.cancel(); });
  await assert.rejects(p, (e) => e.code === "cancelled");
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(file + ".part"), false);
  const r = await w.generate(ok, out());
  assert.ok(r.path);
  w.stop();
});
test("rejects sizes beyond the GPU tier", async () => {
  const w = mk();
  await assert.rejects(w.generate({ ...ok, width: 768, height: 768 }, out()), (e) => e.code === "too_large");
  w.stop();
});
test("rejects bad parameters", async () => {
  const w = mk();
  await assert.rejects(w.generate({ ...ok, prompt: " " }, out()), (e) => e.code === "bad_params");
  await assert.rejects(w.generate({ ...ok, steps: 999 }, out()), (e) => e.code === "bad_params");
  await assert.rejects(w.generate({ ...ok, width: 515 }, out()), (e) => e.code === "bad_params");
  w.stop();
});
test("surfaces out-of-memory and filtered errors with codes", async () => {
  const w = mk();
  await assert.rejects(w.generate({ ...ok, prompt: "__oom__" }, out()), (e) => e.code === "out_of_memory");
  await assert.rejects(w.generate({ ...ok, prompt: "__filtered__" }, out()), (e) => e.code === "filtered");
  assert.ok((await w.generate(ok, out())).path);
  w.stop();
});
test("a crashed worker fails the request and restarts on the next one", async () => {
  const w = mk({ OWNGEN_FAKE_STEP_DELAY: "0.2" });
  const p = w.generate({ ...ok, steps: 30 }, out(), (e) => { if (e.event === "progress" && e.step === 1) w.child.kill("SIGKILL"); });
  await assert.rejects(p, (e) => e.code === "worker_crashed");
  const r = await w.generate(ok, out());
  assert.ok(r.path);
  w.stop();
});
test("reports a missing runtime clearly", async () => {
  const w = new EngineWorker({ python: "/nonexistent/python", engine, cwd: os.tmpdir() });
  await assert.rejects(w.generate(ok, out()), (e) => e.code === "runtime_missing");
});

// ---- video (Labs): fake engine encodes a real MP4 with imageio-ffmpeg
const videoDir = fs.mkdtempSync(path.join(os.tmpdir(), "og-vdir-"));
fs.writeFileSync(path.join(videoDir, "config.json"), "{}");
const vok = { prompt: "waves", width: 384, height: 384, steps: 4, guidance: 7.5, seed: 3, negative: "", loop: false };
const mkv = (env = {}) => mk({ OWNGEN_VIDEO_DIR: videoDir, ...env });
const outV = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "og-v-")); return [path.join(d, "x.mp4"), path.join(d, "p", "poster.png")]; };

test("ready reports video limits", async () => {
  const w = mkv();
  const info = await w.start();
  assert.deepEqual(info.video_limits, { tier: "low", max_pixels: 512 * 384, max_side: 512 });
  w.stop();
});
test("generates an MP4 and a poster, with progress", async () => {
  const w = mkv(), [file, poster] = outV(), events = [];
  const r = await w.generateVideo(vok, file, poster, (e) => events.push(e));
  assert.equal(r.frames, 16); assert.equal(r.fps, 8); assert.equal(r.poster, poster);
  assert.equal(fs.readFileSync(file).subarray(4, 8).toString(), "ftyp", "is an MP4");
  assert.equal(fs.readFileSync(poster).subarray(1, 4).toString(), "PNG");
  assert.ok(events.some((e) => e.event === "progress" && e.step === 4));
  assert.equal(fs.readdirSync(path.dirname(file)).filter((f) => f.includes(".part")).length, 0);
  w.stop();
});
test("loop option makes a longer (ping-pong) clip", async () => {
  const w = mkv(), [a, pa] = outV(), [b, pb] = outV();
  await w.generateVideo(vok, a, pa); await w.generateVideo({ ...vok, loop: true }, b, pb);
  assert.ok(fs.statSync(b).size > fs.statSync(a).size);
  w.stop();
});
test("video sizes beyond the tier are refused; image limits are unaffected", async () => {
  const w = mkv();
  await assert.rejects(w.generateVideo({ ...vok, width: 512, height: 512 }, ...outV()), (e) => e.code === "too_large");
  assert.ok((await w.generate(ok, out())).path, "512x512 image still fine");
  w.stop();
});
test("video cancel leaves no files and the worker keeps working", async () => {
  const w = mkv({ OWNGEN_FAKE_STEP_DELAY: "0.05" }), [file, poster] = outV();
  const p = w.generateVideo({ ...vok, steps: 40 }, file, poster, (e) => { if (e.event === "progress" && e.step === 1) w.cancel(); });
  await assert.rejects(p, (e) => e.code === "cancelled");
  assert.equal(fs.existsSync(file), false);
  assert.ok((await w.generateVideo(vok, ...outV())).path);
  w.stop();
});
test("missing video add-on is reported", async () => {
  const w = mk({ OWNGEN_VIDEO_DIR: "/nonexistent" });
  await assert.rejects(w.generateVideo(vok, ...outV()), (e) => e.code === "video_missing");
  w.stop();
});
test("startup timeout is logged with its reason and kept for diagnostics", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-hang-"));
  const hang = path.join(dir, "hang.py");
  fs.writeFileSync(hang, "import sys, time\nprint('[engine] importing torch', file=sys.stderr, flush=True)\ntime.sleep(60)\n");
  const logs = [];
  const log = { info: (m) => logs.push(m), warn: (m) => logs.push("WARN " + m) };
  const w = new EngineWorker({ python: "python3", engine: hang, cwd: dir, log, startupMs: 1500 });
  await assert.rejects(w.start(), (e) => e.code === "startup_timeout");
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(logs.some((l) => l === "engine: [engine] importing torch"), logs.join("\n"));
  assert.ok(logs.some((l) => /startup timed out .*last output: \[engine\] importing torch/.test(l)), logs.join("\n"));
  assert.ok(logs.some((l) => /engine exited \(killed: no "ready" after 2s\)/.test(l)), logs.join("\n"));
  assert.equal(w.lastError.code, "startup_timeout");
});
test("stopping during startup settles start() instead of leaving it hanging", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-hang-"));
  const hang = path.join(dir, "hang.py");
  fs.writeFileSync(hang, "import time\ntime.sleep(60)\n");
  const w = new EngineWorker({ python: "python3", engine: hang, cwd: dir, startupMs: 60000 });
  const started = w.start();
  await new Promise((r) => setTimeout(r, 300));
  await w.stop();
  await assert.rejects(started, (e) => e.code === "worker_crashed");
  assert.equal(w.lastError, null);
});
