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

function mkVideo({ env = {}, lora = true } = {}) {
  const dir = tmp();
  const f = (n) => { const p = path.join(dir, n); fs.writeFileSync(p, "x"); return p; };
  const args = ["--diffusion-model", f("wan.gguf"), "--t5xxl", f("umt5.gguf"), "--tae", f("taew2_2.safetensors"), "--lora-model-dir", dir, "--offload-to-cpu"];
  if (lora) f("fastwan.safetensors");
  return track(new Engine({ exe: process.execPath, prefixArgs: [FAKE], args, cwd: dir, keyDir: path.join(dir, "keys"), env, pollMs: 20, startupMs: 15000 }));
}
const recipe = { lora: "fastwan.safetensors", steps: 3, sampler: "lcm", sigmas: [1, 0.757, 0.522, 0], fps: 16 };
const vreq = { prompt: "a fox trotting through snow", width: 832, height: 480, frames: 33, fps: 16, seed: 9 };

test("video: makes a clip as an AVI of JPEG frames, with progress for the 3 steps", async () => {
  const avi = require("../lib/avi.cjs");
  const e = mkVideo({ env: { OWNGEN_FAKE_STEP_DELAY: "0.03" } }), events = [];
  const r = await e.generateVideo(vreq, { recipe, onEvent: (ev) => events.push(ev) });
  const clip = avi.parse(r.avi);
  assert.equal(clip.frames.length, 33);
  assert.equal(r.frames, 33);
  assert.equal(r.fps, 16);
  assert.equal(r.seed, 9);
  for (const f of clip.frames) assert.equal(f.readUInt16BE(0), 0xffd8, "each frame is a JPEG");
  assert.deepEqual(events.filter((ev) => ev.stage === "generating").at(-1), { event: "progress", stage: "generating", step: 3, total: 3 });
  assert.equal(events.at(-1).stage, "finishing");
  // Diagnostics still find the stage times after the long progress bars of a video job.
  assert.deepEqual(stageTimes(e.jobTimes), { prompt: 7.39, sampling: 31.32, decode: 3.64 });
  // The video model loads after the text encoder: the stage must not flick to "drawing" and back to "loading".
  const firstStep = events.findIndex((ev) => ev.event === "progress" && ev.stage === "generating");
  assert.ok(firstStep > 0);
  assert.ok(!events.slice(0, firstStep).some((ev) => ev.stage === "generating"), JSON.stringify(events.slice(0, firstStep)));
  // ...and once drawing has started, the decoder loading late is "finishing", never "drawing" or "loading" again.
  const after = events.slice(firstStep);
  assert.ok(after.every((ev) => ev.event === "progress" || ev.stage === "finishing"), JSON.stringify(after));
});
test("video: the request carries the FastWan recipe (LoRA, LCM, sigmas) and asks for AVI", async () => {
  const e = mkVideo();
  await e.start();
  const seen = [];
  const orig = global.fetch;
  global.fetch = async (url, opts) => { if (/vid_gen$/.test(url)) seen.push(JSON.parse(opts.body)); return orig(url, opts); };
  try { await e.generateVideo({ ...vreq, frames: 81 }, { recipe }); } finally { global.fetch = orig; }
  const b = seen[0];
  assert.equal(b.output_format, "avi");
  assert.equal(b.video_frames, 81);
  assert.equal(b.fps, 16);
  assert.deepEqual(b.sample_params, { sample_method: "lcm", sample_steps: 3, custom_sigmas: [1, 0.757, 0.522, 0], guidance: { txt_cfg: 1 } });
  assert.deepEqual(b.lora, [{ path: "fastwan.safetensors", multiplier: 1 }]);
});
test("video: a missing LoRA fails the clip with a clear error", async () => {
  const e = mkVideo({ lora: false });
  await assert.rejects(e.generateVideo(vreq, { recipe }), (err) => err.code === "generation_failed" && /clip could not be generated/.test(err.message));
});
test("an engine started for video refuses image requests (the app must restart it)", async () => {
  const e = mkVideo();
  await assert.rejects(e.generate(req), (err) => err.code === "bad_params");
});
test("video progress: tiling is part of finishing", () => {
  assert.deepEqual(mapProgress({ stage: "tiling", completed: 2, total: 10 }), { event: "stage", stage: "finishing" });
});

test("style models and a starting picture are sent to the engine", async () => {
  const dir = tmp();
  const f = (n) => { const x = path.join(dir, n); fs.writeFileSync(x, "x"); return x; };
  const args = ["--diffusion-model", f("d.gguf"), "--llm", f("l.gguf"), "--vae", f("v.safetensors"), "--lora-model-dir", dir, "--offload-to-cpu"];
  f("anime.safetensors");
  const e = track(new Engine({ exe: process.execPath, prefixArgs: [FAKE], args, cwd: dir, keyDir: path.join(dir, "keys"), pollMs: 20, startupMs: 15000 }));
  const initImage = png.encode(64, 48, Buffer.alloc(64 * 48 * 3, 90));
  const r = await e.generate({ ...req, initImage, strength: 0.6, lora: [{ path: "anime.safetensors", multiplier: 1 }] });
  assert.equal(png.decode(r.png).width, 64);
  assert.match(e.tail, /lora anime\.safetensors x1/);
  assert.match(e.tail, /init image 64x48 strength 0\.6/);
  // a starting picture of the wrong size is refused by the engine and reported as a failed picture
  await assert.rejects(() => e.generate({ ...req, width: 80, initImage, strength: 0.6 }), (err) => err.code === "generation_failed");
  // a style model that is not in the folder fails clearly instead of being ignored
  await assert.rejects(() => e.generate({ ...req, lora: [{ path: "missing.safetensors", multiplier: 1 }] }), (err) => err.code === "generation_failed");
  await e.stop();
});
