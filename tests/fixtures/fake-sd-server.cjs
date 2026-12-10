#!/usr/bin/env node
// A stand-in for stable-diffusion.cpp's sd-server, for tests without a GPU. It accepts the same
// command-line options the app passes and implements the parts of the native job API the app uses:
//   GET  /sdcpp/v1/capabilities      POST /sdcpp/v1/img_gen
//   GET  /sdcpp/v1/jobs/{id}         POST /sdcpp/v1/jobs/{id}/cancel
// Prompts can trigger failures: "__oom__" (out of GPU memory), "__crash__" (process dies), "__fail__".
// OWNGEN_FAKE_STEP_DELAY (seconds per step, default 0.01) slows it down for UI tests.
const http = require("node:http");
const fs = require("node:fs");
const crypto = require("node:crypto");
const png = require("../../lib/png.cjs");

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : def; };
const host = opt("--listen-ip", "127.0.0.1");
const port = Number(opt("--listen-port", "1234"));
const keyFile = opt("--api-key-file", null);
const key = keyFile ? fs.readFileSync(keyFile, "utf8").trim() : null;
const models = ["--diffusion-model", "--llm", "--vae"].map((o) => opt(o, null)).filter(Boolean);
const delay = Number(process.env.OWNGEN_FAKE_STEP_DELAY || "0.01") * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const jobs = new Map();
let queue = Promise.resolve();
let loaded = false;
let next = 1;

function image(width, height, seed, prompt) {
  const h = crypto.createHash("sha256").update(`${seed}:${prompt}`).digest();
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      rgb[i] = (h[0] + (x * 255) / width) & 0xff;
      rgb[i + 1] = (h[1] + (y * 255) / height) & 0xff;
      rgb[i + 2] = (h[2] + ((x ^ y) & 0x3f)) & 0xff;
    }
  }
  return png.encode(width, height, rgb);
}

async function run(job) {
  const p = job.request;
  const set = (progress) => { job.progress = { ...progress, elapsed_ms: Date.now() - job.created * 1000 }; };
  const stop = () => job.cancel_requested && (job.status = "cancelled", job.error = { code: "cancelled", message: "cancelled" }, job.progress = null, true);
  job.status = "generating";
  job.started = Math.floor(Date.now() / 1000);
  if (!loaded) {
    for (const m of models) {
      if (!fs.existsSync(m)) {
        console.log(`[E] failed to load model from '${m}'`);
        job.status = "failed"; job.error = { code: "generation_failed", message: "failed to load model" }; return;
      }
    }
    for (let i = 0; i <= 10; i++) { set({ stage: "loading", completed: i * 40, total: 400, unit: "tensors" }); await sleep(delay); if (stop()) return; }
    loaded = true;
  }
  set({ stage: "preparing" }); await sleep(delay);
  const steps = p.sample_params?.sample_steps || 8;
  set({ stage: "sampling", completed: 0, total: steps, unit: "steps" });
  for (let s = 1; s <= steps; s++) {
    await sleep(delay);
    if (stop()) return;
    if (/__oom__/.test(p.prompt) && s === 2) {
      console.log("[E] ggml_backend_cuda_buffer_type_alloc_buffer: allocating 2048.00 MiB on device 0: cudaMalloc failed: out of memory");
      job.status = "failed"; job.error = { code: "generation_failed", message: "generation failed" }; job.progress = null; return;
    }
    if (/__fail__/.test(p.prompt) && s === 2) { job.status = "failed"; job.error = { code: "generation_failed", message: "something odd happened" }; return; }
    if (/__crash__/.test(p.prompt) && s === 2) { console.log("[E] fatal error"); process.exit(3); }
    set({ stage: "sampling", completed: s, total: steps, unit: "steps" });
  }
  await sleep(delay);
  console.log("[I] sample completed in 31.32 s --- executor.cpp:249");
  set({ stage: "vae_decode" }); await sleep(delay);
  console.log("[I] vae_decode completed in 3.64 s --- executor.cpp:249");
  if (stop()) return;
  const seed = p.seed === undefined || p.seed < 0 ? Math.floor(Math.random() * 2 ** 31) : p.seed;
  job.result = { output_format: "png", images: [{ index: 0, b64_json: image(p.width || 512, p.height || 512, seed, p.prompt).toString("base64") }] };
  job.status = "completed";
  job.completed = Math.floor(Date.now() / 1000);
  job.progress = null;
}

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const auth = req.headers.authorization === `Bearer ${key}` || req.headers["x-api-key"] === key;
  if (key && !auth) return send(res, 401, { error: "unauthorized" });
  const url = new URL(req.url, "http://x");
  if (req.method === "GET" && url.pathname === "/sdcpp/v1/capabilities") {
    return send(res, 200, { model: { name: models[0] ? require("node:path").basename(models[0]) : null }, limits: { max_batch_count: 8 } });
  }
  if (req.method === "POST" && url.pathname === "/sdcpp/v1/img_gen") {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      let p;
      try { p = JSON.parse(body); } catch { return send(res, 400, { error: "invalid JSON", code: "invalid_request" }); }
      if (typeof p.prompt !== "string" || !(p.width > 0) || !(p.height > 0)) return send(res, 400, { error: "invalid request", code: "invalid_request" });
      const id = `job_${next++}`;
      const job = { id, kind: "img_gen", status: "queued", created: Math.floor(Date.now() / 1000), request: p, progress: { stage: "waiting" } };
      jobs.set(id, job);
      queue = queue.then(() => (job.status === "queued" ? run(job) : null));
      send(res, 202, { id, kind: "img_gen", status: "queued", created: job.created, poll_url: `/sdcpp/v1/jobs/${id}` });
    });
    return;
  }
  const m = /^\/sdcpp\/v1\/jobs\/([^/]+)(\/cancel)?$/.exec(url.pathname);
  if (m && jobs.has(m[1])) {
    const job = jobs.get(m[1]);
    if (req.method === "POST" && m[2]) {
      if (job.status === "queued") { job.status = "cancelled"; job.error = { code: "cancelled", message: "cancelled" }; }
      else job.cancel_requested = true;
      return send(res, 200, { id: job.id, status: job.status, cancel_requested: true });
    }
    if (req.method === "GET" && !m[2]) {
      const { request, cancel_requested, ...pub } = job;
      return send(res, 200, pub);
    }
  }
  send(res, 404, { error: "not found" });
});
// Exit if the test process that started us goes away, so no fake servers are left behind.
const parent = process.ppid;
setInterval(() => { if (process.ppid !== parent) process.exit(0); }, 1000);
server.on("error", (e) => { console.log(`[E] failed to bind ${host}:${port}: ${e.code}`); process.exit(1); });
server.listen(port, host, () => console.log(`[I] listening on: http://${host}:${port}`));
