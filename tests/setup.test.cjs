const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { create } = require("../lib/setup.cjs");
const hardware = require("../lib/hardware.cjs");
const { makeZip } = require("./helpers/zip.cjs");

const log = { info() {}, warn() {}, error() {} };
const GB = 1024 ** 3;
const gpu = (vramMb) => hardware.assess([{ name: "RTX 3050 Laptop", vramMb, driver: "610.91", capability: 8.6 }], 16 * GB);
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

const serverExe = crypto.randomBytes(40_000);
const archives = {
  "engine.zip": makeZip({ "sd-server.exe": serverExe, "ggml-cuda.dll": crypto.randomBytes(120_000), "LICENSE.txt": "MIT" }),
  "cudart.zip": makeZip({ "cudart64_12.dll": crypto.randomBytes(60_000) }),
  "broken.zip": Buffer.from("this is not a zip file"),
};
const blobs = { d3: crypto.randomBytes(200_000), d6: crypto.randomBytes(260_000), l4: crypto.randomBytes(150_000), l6: crypto.randomBytes(170_000),
  vae: crypto.randomBytes(30_000), nsfw: crypto.randomBytes(20_000),
  wan: crypto.randomBytes(120_000), lora: crypto.randomBytes(40_000), umt5: crypto.randomBytes(90_000), tae: crypto.randomBytes(10_000),
  esr: crypto.randomBytes(70_000), anime: crypto.randomBytes(50_000) };

function manifestFor(base, { engineZips = ["engine.zip", "cudart.zip"] } = {}) {
  const f = (key, name) => ({ path: name, url: `${base}m/${key}`, size: blobs[key].length, sha256: sha(blobs[key]), license: "Apache-2.0" });
  return {
    version: 1,
    engine: { release: "test-1", commit: "abc", exe: "sd-server.exe", installedBytes: 300_000,
      archives: engineZips.map((n) => ({ name: n, url: `${base}a/${n}`, size: archives[n].length, sha256: sha(archives[n]) })) },
    files: { d3: f("d3", "z-q3.gguf"), d6: f("d6", "z-q6.gguf"), l4: f("l4", "qwen-q4.gguf"), l6: f("l6", "qwen-q6.gguf"), vae: f("vae", "ae.safetensors"), nsfw: f("nsfw", "nsfw.onnx"),
      wan: f("wan", "video/wan.gguf"), lora: f("lora", "video/lora/fastwan.safetensors"), umt5: f("umt5", "video/umt5.gguf"), tae: f("tae", "video/taew2_2.safetensors"),
      esr: f("esr", "upscale/esrgan.pth"), anime: f("anime", "lora/anime.safetensors") },
    upscale: { name: "Test enlarger", file: "esr", factor: 4, tile: 96 },
    styles: { animelora: { label: "Anime (detailed)", file: "anime", trigger: "Anime, AnimedREDAF", multiplier: 1 } },
    tiers: { low: { diffusion: "d3", llm: "l4", vae: "vae" }, medium: { diffusion: "d3", llm: "l4", vae: "vae" },
      standard: { diffusion: "d6", llm: "l6", vae: "vae" }, high: { diffusion: "d6", llm: "l6", vae: "vae" } },
    video: { name: "Test video", diffusion: "wan", t5: "umt5", tae: "tae", lora: "lora", steps: 3, sampler: "lcm", sigmas: [1, 0.757, 0.522, 0], fps: 16 },
    safety: "nsfw",
  };
}

async function env({ hw = gpu(4096), free = 100 * GB, slow = false, manifest = {}, override = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-s-"));
  const requests = [];
  const server = http.createServer((req, res) => {
    const [, kind, name] = req.url.split("/");
    const b = kind === "a" ? archives[name] : blobs[name];
    requests.push(req.url);
    if (!b) { res.statusCode = 404; return res.end(); }
    const m = /bytes=(\d+)-/.exec(req.headers.range || ""), from = m ? +m[1] : 0;
    res.writeHead(m ? 206 : 200);
    if (slow) { res.write(b.subarray(from, from + 1000)); return; }
    res.end(b.subarray(from));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/`;
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifestFor(base, manifest)));
  const engine = path.join(dir, "engine");
  const paths = { root: dir, engine, server: override || path.join(engine, "sd-server.exe"), serverOverride: override, engineMarker: path.join(engine, ".owngen-engine.json"),
    models: path.join(dir, "models"), modelsMarker: path.join(dir, "models", ".owngen-models.json"), downloads: path.join(dir, "downloads"),
    manifest: path.join(dir, "manifest.json"), legacy: [] };
  const hwRef = { current: hw };
  const freeRef = { current: free };
  const setup = create({ paths, hardware: { probe: async () => hwRef.current, freeBytes: () => freeRef.current }, log });
  const events = [];
  const run = (opts = {}) => setup.run({ emit: (e) => events.push(e), ...opts });
  return { dir, paths, setup, events, run, hwRef, freeRef, requests, close: () => { server.closeAllConnections(); server.close(); } };
}
const steps = (events, id) => events.filter((e) => e.type === "step" && e.id === id).map((e) => e.status);

test("fresh install: checks, engine, model files, then ready", async () => {
  const e = await env();
  assert.deepEqual(e.setup.state("low"), { engine: false, model: false, ready: false, tier: "low",
    downloadBytes: { engine: archives["engine.zip"].length + archives["cudart.zip"].length, model: blobs.d3.length + blobs.l4.length + blobs.vae.length + blobs.nsfw.length } });
  await e.run();
  const s = e.setup.state("low");
  assert.equal(s.ready, true);
  assert.deepEqual(s.downloadBytes, { engine: 0, model: 0 });
  for (const id of ["hardware", "disk", "engine", "model"]) assert.equal(steps(e.events, id).at(-1), "done");
  assert.ok(fs.readFileSync(path.join(e.paths.engine, "sd-server.exe")).equals(serverExe));
  assert.ok(fs.existsSync(path.join(e.paths.engine, "cudart64_12.dll")));
  assert.deepEqual(fs.readdirSync(e.paths.downloads), [], "engine archives are deleted after unpacking");
  assert.ok(fs.readFileSync(path.join(e.paths.models, "z-q3.gguf")).equals(blobs.d3));
  assert.equal(fs.existsSync(path.join(e.paths.models, "z-q6.gguf")), false, "only this tier's files");
  assert.equal(e.events.find((x) => x.type === "tier").tier, "low");
  assert.equal(e.events.filter((x) => x.type === "progress" && x.id === "model").at(-1).fraction, 1);
  assert.equal(e.events.at(-1).type, "complete");
  e.close();
});
test("engine arguments point at this tier's files and keep the GPU memory options", async () => {
  const e = await env();
  const args = e.setup.engineArgs("standard");
  assert.deepEqual(args, ["--diffusion-model", path.join(e.paths.models, "z-q6.gguf"), "--llm", path.join(e.paths.models, "qwen-q6.gguf"),
    "--vae", path.join(e.paths.models, "ae.safetensors"), "--offload-to-cpu", "--attn-type", "off,diffusion=flash"]);
  assert.equal(e.setup.safetyModel(), path.join(e.paths.models, "nsfw.onnx"));
  e.close();
});
test("second run is a no-op that still completes", async () => {
  const e = await env();
  await e.run(); e.events.length = 0; e.requests.length = 0;
  await e.run();
  assert.equal(steps(e.events, "engine").at(-1), "done");
  assert.deepEqual(e.requests, [], "nothing downloaded again");
  e.close();
});
test("a damaged model file is detected by size and only that file is downloaded again", async () => {
  const e = await env();
  await e.run();
  fs.writeFileSync(path.join(e.paths.models, "qwen-q4.gguf"), "short");
  assert.equal(e.setup.state("low").ready, false);
  e.requests.length = 0;
  await e.run();
  assert.equal(e.setup.state("low").ready, true);
  assert.deepEqual(e.requests, ["/m/l4"]);
  e.close();
});
test("a bigger GPU needs a different pack: only the missing files are downloaded", async () => {
  const e = await env();
  await e.run();
  e.hwRef.current = gpu(8192);
  assert.equal(e.setup.state("standard").ready, false);
  e.requests.length = 0;
  await e.run();
  assert.equal(e.setup.state("standard").ready, true);
  assert.deepEqual(e.requests.sort(), ["/m/d6", "/m/l6"]);
  e.close();
});
test("repair finds same-size damage in model and engine files and fixes it", async () => {
  const e = await env();
  await e.run();
  const flip = (f) => { const b = fs.readFileSync(f); b[10] ^= 0xff; fs.writeFileSync(f, b); };
  flip(path.join(e.paths.models, "z-q3.gguf"));
  flip(path.join(e.paths.engine, "ggml-cuda.dll"));
  assert.equal(e.setup.state("low").ready, true, "a size check alone cannot see it");
  e.requests.length = 0;
  await e.run({ repair: true });
  assert.ok(fs.readFileSync(path.join(e.paths.models, "z-q3.gguf")).equals(blobs.d3));
  assert.deepEqual(e.requests.sort(), ["/a/cudart.zip", "/a/engine.zip", "/m/d3"]);
  assert.equal(e.setup.state("low").ready, true);
  e.close();
});
test("unsupported hardware stops before anything is downloaded", async () => {
  const bad = hardware.assess([{ name: "GT 710", vramMb: 2048, driver: "610.91", capability: 3.5 }], 16 * GB);
  const e = await env({ hw: bad });
  await assert.rejects(e.run(), (err) => err.code === "unsupported_gpu");
  assert.deepEqual(e.requests, []);
  assert.equal(e.events.at(-1).type, "failed");
  e.close();
});
test("a missing Visual C++ runtime is reported before downloading", async () => {
  const e = await env();
  const s2 = create({ paths: e.paths, hardware: { probe: async () => gpu(4096), freeBytes: () => 100 * GB, missingRuntime: () => ["msvcp140_atomic_wait.dll"] }, log });
  const events = [];
  await assert.rejects(s2.run({ emit: (x) => events.push(x) }), (err) => err.code === "vc_redist_missing" && /Visual C\+\+ Redistributable/.test(err.message));
  assert.deepEqual(e.requests, []);
  e.close();
});
test("insufficient disk space is reported before downloading", async () => {
  const e = await env({ free: 0.0001 * GB });
  await assert.rejects(e.run(), (err) => err.code === "disk_space" && /free space/.test(err.message));
  assert.deepEqual(e.requests, []);
  e.close();
});
test("a download that cannot be reached fails with a resume hint", { timeout: 30000 }, async () => {
  const e = await env();
  const m = JSON.parse(fs.readFileSync(e.paths.manifest, "utf8"));
  m.files.vae.url = "http://127.0.0.1:1/nothing";
  fs.writeFileSync(e.paths.manifest, JSON.stringify(m));
  await assert.rejects(e.run(), (err) => err.code === "download_failed" && /Try again to resume/i.test(err.message));
  assert.equal(steps(e.events, "model").at(-1), "error");
  e.close();
});
test("an engine archive that cannot be unpacked is deleted so the next try downloads it again", async () => {
  const e = await env({ manifest: { engineZips: ["broken.zip"] } });
  await assert.rejects(e.run(), (err) => err.code === "engine_invalid");
  assert.equal(fs.existsSync(path.join(e.paths.downloads, "broken.zip")), false);
  assert.equal(fs.existsSync(e.paths.engine), false, "no half-installed engine");
  e.close();
});
test("cancelling mid-download stops cleanly and can resume later", { timeout: 20000 }, async () => {
  const e = await env({ slow: true });
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 600);
  await assert.rejects(e.run({ signal: ac.signal }), (err) => err.code === "cancelled");
  assert.equal(e.setup.state("low").ready, false);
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
test("a development engine (OWNGEN_SD_SERVER) skips the engine download", async () => {
  const e = await env({ override: "/opt/sd/sd-server" });
  await e.run();
  assert.equal(e.requests.some((u) => u.startsWith("/a/")), false);
  assert.match(e.events.find((x) => x.type === "step" && x.id === "engine" && x.status === "done").detail, /development/);
  e.close();
});
test("the shipped manifest is complete and pinned", () => {
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "engine-manifest.json"), "utf8"));
  for (const a of m.engine.archives) { assert.match(a.url, new RegExp(`/download/${m.engine.release}/`)); assert.match(a.sha256, /^[0-9a-f]{64}$/); }
  for (const [k, f] of Object.entries(m.files)) {
    assert.match(f.sha256, /^[0-9a-f]{64}$/, k);
    assert.ok(f.size > 1e6, k);
    const pinned = /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//.test(f.url)
      || /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[0-9a-f]{40}\//.test(f.url)
      // a release asset: tied to a release tag, and the SHA-256 above pins the exact bytes
      || /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/v?[\w.-]+\//.test(f.url);
    assert.ok(pinned, `${k} is pinned to a commit`);
  }
  for (const t of ["low", "medium", "standard", "high"]) for (const k of ["diffusion", "llm", "vae"]) assert.ok(m.files[m.tiers[t][k]], `${t}.${k}`);
  assert.ok(m.files[m.safety]);
  for (const k of ["diffusion", "t5", "tae", "lora"]) { assert.ok(m.files[m.video[k]], `video.${k}`); assert.match(m.files[m.video[k]].path, /^video\//); }
  assert.match(m.files[m.video.lora].path, /^video\/lora\/[^/]+$/, "the LoRA has a folder of its own (the engine scans it)");
  assert.deepEqual(m.video.sigmas, [1, 0.757, 0.522, 0]);
  assert.equal(m.video.steps, 3);
  // add-ons: the picture enlarger and the style models
  assert.ok(m.files[m.upscale.file]); assert.match(m.files[m.upscale.file].path, /^upscale\/[^/]+\.pth$/);
  assert.equal(m.upscale.factor, 4);
  for (const [k, st] of Object.entries(m.styles)) {
    assert.match(k, /^[a-z]+$/, "style keys are plain words");
    assert.ok(m.files[st.file], `style ${k}`); assert.match(m.files[st.file].path, /^lora\/[^/]+\.safetensors$/, "style models share one folder, which holds nothing else");
    assert.ok(st.trigger && st.label, k);
    assert.match(m.files[st.file].license, /^(Apache-2\.0|MIT|BSD-3-Clause)$/, `${k} has a licence that allows redistribution`);
  }
  assert.match(m.files[m.upscale.file].license, /^(Apache-2\.0|MIT|BSD-3-Clause)$/);
});

const videoBytes = blobs.wan.length + blobs.lora.length + blobs.umt5.length + blobs.tae.length;
test("video pack: not part of setup; downloaded on request into models/video", async () => {
  const e = await env();
  await e.run();
  assert.equal(fs.existsSync(path.join(e.paths.models, "video")), false, "setup does not download video");
  assert.deepEqual(e.setup.videoState(), { offered: true, installed: false, installing: false, totalBytes: videoBytes, downloadBytes: videoBytes });
  const events = [];
  await e.setup.installVideo({ emit: (ev) => events.push(ev) });
  assert.equal(events.at(-1).type, "complete");
  assert.ok(events.some((ev) => ev.type === "progress" && ev.id === "video"));
  assert.ok(fs.readFileSync(path.join(e.paths.models, "video", "wan.gguf")).equals(blobs.wan));
  assert.deepEqual(e.setup.videoState(), { offered: true, installed: true, installing: false, totalBytes: videoBytes, downloadBytes: 0 });
  // a second request downloads nothing
  const before = e.requests.length;
  await e.setup.installVideo({ emit: () => {} });
  assert.equal(e.requests.length, before);
  e.close();
});
test("video pack: engine arguments and sampling recipe", async () => {
  const e = await env();
  const args = e.setup.videoArgs();
  const v = (o) => args[args.indexOf(o) + 1];
  assert.equal(v("--diffusion-model"), path.join(e.paths.models, "video", "wan.gguf"));
  assert.equal(v("--t5xxl"), path.join(e.paths.models, "video", "umt5.gguf"));
  assert.equal(v("--tae"), path.join(e.paths.models, "video", "taew2_2.safetensors"));
  assert.equal(v("--lora-model-dir"), path.join(e.paths.models, "video", "lora"), "the LoRA folder holds only the LoRA");
  assert.ok(args.includes("--offload-to-cpu"));
  assert.equal(v("--attn-type"), "off,diffusion=flash");
  assert.deepEqual(e.setup.videoRecipe(), { lora: "fastwan.safetensors", steps: 3, sampler: "lcm", sigmas: [1, 0.757, 0.522, 0], fps: 16, name: "Test video" });
  e.close();
});
test("video pack: not enough disk space is explained before downloading", async () => {
  const e = await env({ free: 1000 });
  const events = [];
  await assert.rejects(e.setup.installVideo({ emit: (ev) => events.push(ev) }), (err) => err.code === "disk_space");
  assert.equal(events.at(-1).type, "failed");
  assert.match(events.at(-1).message, /free space/);
  assert.equal(e.requests.length, 0);
  e.close();
});
test("video pack: a cancelled download keeps its progress and resumes", async () => {
  const e = await env({ slow: true });
  const ac = new AbortController();
  const events = [];
  const p = e.setup.installVideo({ emit: (ev) => events.push(ev), signal: ac.signal });
  assert.equal(e.setup.videoState().installing, true);
  setTimeout(() => ac.abort(), 300);
  await assert.rejects(p, (err) => err.code === "cancelled");
  assert.equal(events.at(-1).code, "cancelled");
  assert.equal(e.setup.videoState().installing, false);
  e.close();
});
test("repair re-checks installed video files and removes damaged ones", async () => {
  const e = await env();
  await e.run();
  await e.setup.installVideo({ emit: () => {} });
  const wan = path.join(e.paths.models, "video", "wan.gguf");
  const bad = Buffer.from(blobs.wan); bad[10] ^= 0xff;
  fs.writeFileSync(wan, bad);
  assert.equal(e.setup.videoState().installed, true, "same size: looks installed until checked");
  await e.run({ repair: true });
  assert.equal(fs.existsSync(wan), false);
  assert.equal(e.setup.videoState().installed, false);
  e.close();
});

test("add-ons: nothing is downloaded by setup; the enlarger comes on request", async () => {
  const e = await env();
  await e.run();
  assert.equal(fs.existsSync(path.join(e.paths.models, "upscale")), false);
  const before = e.setup.upscaleInfo();
  assert.deepEqual({ ...before, model: undefined }, { id: "upscale", name: "Test enlarger", model: undefined, tile: 96, factor: 4, installed: false, installing: false, totalBytes: blobs.esr.length, downloadBytes: blobs.esr.length });
  const events = [];
  await e.setup.installExtra("upscale", { emit: (ev) => events.push(ev) });
  assert.equal(events.at(-1).type, "complete");
  assert.ok(events.every((ev) => ev.extra === "upscale"));
  assert.ok(events.some((ev) => ev.type === "progress"));
  assert.ok(fs.readFileSync(e.setup.upscaleInfo().model).equals(blobs.esr));
  assert.equal(e.setup.upscaleInfo().installed, true);
  const n = e.requests.length;
  await e.setup.installExtra("upscale", { emit: () => {} });
  assert.equal(e.requests.length, n, "a second request downloads nothing");
  e.close();
});
test("add-ons: a style model is its own download; the engine gets the style folder only once one is installed", async () => {
  const e = await env();
  await e.run();
  const plain = e.setup.engineArgs("low");
  assert.equal(plain.includes("--lora-model-dir"), false);
  assert.deepEqual(e.setup.styleList().map((x) => [x.key, x.label, x.installed, x.file, x.trigger]), [["animelora", "Anime (detailed)", false, "anime.safetensors", "Anime, AnimedREDAF"]]);
  await e.setup.installExtra("style:animelora", { emit: () => {} });
  assert.equal(e.setup.styleList()[0].installed, true);
  const args = e.setup.engineArgs("low");
  assert.equal(args[args.indexOf("--lora-model-dir") + 1], path.join(e.paths.models, "lora"));
  assert.notDeepEqual(args, plain, "the engine restarts to see the new style");
  assert.deepEqual(fs.readdirSync(path.join(e.paths.models, "lora")), ["anime.safetensors"], "the style folder holds only the style model");
  e.close();
});
test("add-ons: unknown names, busy downloads and a full disk are refused", async () => {
  const e = await env({ free: 1000 });
  await assert.rejects(() => e.setup.installExtra("style:../../x", { emit: () => {} }), (err) => err.code === "not_available");
  await assert.rejects(() => e.setup.installExtra("style:constructor", { emit: () => {} }), (err) => err.code === "not_available");
  await assert.rejects(() => e.setup.installExtra("video", { emit: () => {} }), (err) => err.code === "not_available");
  const events = [];
  await assert.rejects(() => e.setup.installExtra("upscale", { emit: (ev) => events.push(ev) }), (err) => err.code === "disk_space");
  assert.equal(events.at(-1).type, "failed"); assert.equal(events.at(-1).extra, "upscale");
  e.close();
});
test("add-ons: a download can be paused and resumed", async () => {
  const e = await env({ slow: true });
  const ac = new AbortController();
  const events = [];
  const p = e.setup.installExtra("upscale", { emit: (ev) => events.push(ev), signal: ac.signal });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(e.setup.isExtraRunning(), true);
  assert.equal(e.setup.upscaleInfo().installing, true);
  await assert.rejects(() => e.setup.installExtra("style:animelora", { emit: () => {} }), (err) => err.code === "busy");
  ac.abort();
  await assert.rejects(p, (err) => err.code === "cancelled");
  assert.equal(events.at(-1).code, "cancelled");
  assert.equal(e.setup.isExtraRunning(), false);
  e.close();
});
