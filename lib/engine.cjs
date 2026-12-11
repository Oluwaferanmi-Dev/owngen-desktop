// Runs stable-diffusion.cpp's sd-server as a private background process and talks to its
// native job API (see docs/ARCHITECTURE.md). The server only listens on 127.0.0.1, on a random
// free port, and refuses requests without a random per-session API key, so other programs and
// web pages on the PC cannot use it.
const { spawn, execFile } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

class EngineError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Windows NTSTATUS exit codes worth explaining.
const STATUS_DLL_NOT_FOUND = 0xc0000135;
const OOM_RE = /out of memory|cudaMalloc failed|failed to allocate|alloc_tensor_range|ErrorOutOfDeviceMemory|not enough memory/i;
const MODEL_RE = /failed to load|load model|cannot load component|cannot inspect model|invalid (gguf|model|safetensors)|unknown model|failed to read|corrupt|tensor .* not found|magic/i;
const DRIVER_RE = /CUDA driver version is insufficient|no CUDA-capable device|cudaGetDeviceCount|PTX was compiled with an unsupported toolchain|no kernel image is available/i;

const MESSAGES = {
  out_of_memory: "Your GPU ran out of memory. Try a smaller size, and close other apps that use the GPU (games, video editors, browsers).",
  worker_crashed: "The image engine stopped unexpectedly. This is usually a GPU driver or memory problem. Try again.",
  model_invalid: "The model files could not be loaded. Choose Repair setup to check and re-download them.",
  engine_missing: "The image engine is missing or damaged. Choose Repair setup to download it again.",
  engine_missing_dll: "The image engine could not start because a Windows file is missing. Install the Microsoft Visual C++ Redistributable (x64), restart your PC, then try again. If that does not help, choose Repair setup.",
  driver: "The image engine cannot use your GPU. Install the latest NVIDIA driver from nvidia.com, restart your PC, then try again.",
  startup_timeout: "The image engine took too long to start. Copy diagnostics and send them to support.",
};

// True if pid is still a running engine process (so a leftover from a crashed session can be stopped
// without risking an unrelated process that reused the PID).
function isEngineProcess(pid, name) {
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      execFile("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { windowsHide: true, timeout: 10000 }, (err, out) =>
        resolve(!err && String(out).toLowerCase().includes(name.toLowerCase())));
    } else if (process.platform === "linux") {
      try { resolve(fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(name)); } catch { resolve(false); }
    } else {
      execFile("ps", ["-p", String(pid), "-o", "command="], { timeout: 10000 }, (err, out) => resolve(!err && String(out).includes(name)));
    }
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

// Maps sd-server's job progress to the app's generation events.
function mapProgress(p) {
  if (!p || typeof p !== "object") return null;
  const stage = String(p.stage || "");
  if (stage === "sampling" && Number(p.total) > 0) return { event: "progress", stage: "generating", step: Number(p.completed) || 0, total: Number(p.total) };
  if (stage === "loading") {
    const total = Number(p.total), done = Number(p.completed) || 0;
    if (!(total > 0)) return { event: "stage", stage: "loading" };
    // sd-server keeps reporting "loading" after the last part has loaded, until the first step finishes.
    return done >= total ? { event: "stage", stage: "generating" } : { event: "progress", stage: "loading", step: done, total };
  }
  if (stage === "preparing" || stage === "conditioning" || stage === "encode_prompt") return { event: "stage", stage: "preparing" };
  if (stage === "vae_decode" || stage === "decoding" || stage === "encoding" || stage === "tiling") return { event: "stage", stage: "finishing" };
  return null;
}

class Engine {
  constructor({ exe, prefixArgs = [], args = [], cwd, env = {}, log, keyDir, startupMs = 120000, pollMs = 250 }) {
    Object.assign(this, { exe, prefixArgs, args, cwd, env, log, keyDir, startupMs, pollMs });
    this.child = null;
    this.ready = null;
    this.info = null;
    this.job = null;          // { id, cancel: bool, reject }
    this.tail = "";
    this.jobOutput = "";
    this.jobTimes = "";      // the engine's "... completed in N s" lines for the current job (progress bars can push them out of jobOutput)
    this.lastError = null;
    this.processName = path.basename(prefixArgs[0] || exe || "sd-server").replace(/\.(exe|cjs|js)$/i, "");
    this.staleChecked = false;
  }

  get pidFile() { return path.join(this.keyDir, "engine.pid"); }

  // If OwnGen crashed or was killed, its engine may still be running and holding GPU memory.
  async #stopLeftover() {
    if (this.staleChecked) return;
    this.staleChecked = true;
    let pid;
    try { pid = Number.parseInt(fs.readFileSync(this.pidFile, "utf8"), 10); } catch { return; }
    fs.rmSync(this.pidFile, { force: true });
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return;
    if (!(await isEngineProcess(pid, this.processName))) return;
    try { process.kill(pid); this.log?.warn(`engine: stopped a leftover engine process (pid ${pid})`); } catch {}
    await sleep(500);
  }

  #fail(err) {
    this.lastError = { code: err.code, message: err.message, at: new Date().toISOString() };
    return err;
  }

  // Changing the model arguments restarts the server on next use.
  async configure(args) {
    if (JSON.stringify(args) === JSON.stringify(this.args)) return;
    this.args = args;
    await this.stop();
  }

  start() {
    if (!this.ready) {
      this.ready = this.#launch(3);
      this.ready.catch(() => { this.ready = null; });
    }
    return this.ready;
  }
  load() { return this.start(); }

  async #launch(attempts) {
    for (let i = 1; ; i++) {
      try {
        return await this.#launchOnce();
      } catch (err) {
        // A port can be taken between choosing it and the server binding it: try another one.
        if (err.code === "port_in_use" && i < attempts) { this.log?.warn("engine: port in use, retrying"); continue; }
        throw this.#fail(err);
      }
    }
  }

  async #launchOnce() {
    if (!this.prefixArgs.length && !fs.existsSync(this.exe)) throw new EngineError("engine_missing", MESSAGES.engine_missing);
    await this.#stopLeftover();
    const port = await freePort();
    const key = crypto.randomBytes(24).toString("hex");
    fs.mkdirSync(this.keyDir, { recursive: true });
    const keyFile = path.join(this.keyDir, `engine-${process.pid}-${port}.key`);
    fs.writeFileSync(keyFile, key, { mode: 0o600 });
    const args = [...this.prefixArgs, ...this.args, "--listen-ip", "127.0.0.1", "--listen-port", String(port), "--api-key-file", keyFile];
    this.log?.info(`engine: starting ${path.basename(this.exe)} on 127.0.0.1:${port}`);
    let child;
    try {
      child = spawn(this.exe, args, { cwd: this.cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...this.env } });
    } catch {
      fs.rmSync(keyFile, { force: true });
      throw new EngineError("engine_missing", MESSAGES.engine_missing);
    }
    this.child = child;
    this.tail = "";
    this.jobOutput = "";
    try { fs.writeFileSync(this.pidFile, String(child.pid)); } catch {}
    const started = Date.now();
    const exited = new Promise((resolve) => {
      child.on("error", (e) => resolve({ error: e }));
      child.on("close", (code, signal) => resolve({ code, signal }));
    });
    const onOutput = (d) => {
      const s = d.toString("utf8");
      this.tail = (this.tail + s).slice(-16000);
      this.jobOutput = (this.jobOutput + s).slice(-16000);
      for (const line of s.split(/[\r\n]+/)) {
        const t = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trim();
        if (/^\[[IWED]\]$/.test(t)) continue;
        if (t && !/\|\s*\d+\/\d+|[█▏▎▍▌▋▊▉]/.test(t)) this.log?.info("engine: " + t.slice(0, 600)); // skip progress bars
        if (/ completed in [\d.]+ (ms|s)\b/.test(t)) this.jobTimes = (this.jobTimes + t + "\n").slice(-4000);
      }
    };
    child.stdout.on("data", onOutput);
    child.stderr.on("data", onOutput);
    exited.then((r) => {
      fs.rmSync(keyFile, { force: true });
      try { if (fs.readFileSync(this.pidFile, "utf8") === String(child.pid)) fs.rmSync(this.pidFile, { force: true }); } catch {}
      const why = r.error ? `spawn error ${r.error.code || r.error.message}` : r.signal ? `signal ${r.signal}` : `code ${r.code}`;
      this.log?.warn(`engine exited (${why}) after ${Math.round((Date.now() - started) / 1000)}s`);
      if (this.child === child) this.#died(r);
    });

    this.base = `http://127.0.0.1:${port}`;
    this.key = key;
    const deadline = Date.now() + this.startupMs;
    for (;;) {
      const done = await Promise.race([exited, sleep(250).then(() => null)]);
      if (done) throw this.#exitError(done, true);
      try {
        const res = await fetch(this.base + "/sdcpp/v1/capabilities", { headers: this.#headers(), signal: AbortSignal.timeout(2000) });
        if (res.ok) {
          const caps = await res.json().catch(() => ({}));
          this.info = { port, pid: child.pid, startedAt: new Date().toISOString(), model: caps?.model?.name || caps?.runtime?.model || null };
          this.log?.info(`engine: ready after ${((Date.now() - started) / 1000).toFixed(1)}s`);
          return this.info;
        }
        if (res.status === 401) throw new EngineError("worker_crashed", "The image engine refused the app's key.");
      } catch (err) {
        if (err instanceof EngineError) { child.kill(); throw err; }
      }
      if (Date.now() > deadline) {
        this.log?.warn(`engine: no answer after ${Math.round(this.startupMs / 1000)}s; last output: ${this.tail.slice(-1500).trim() || "(none)"}`);
        child.kill();
        throw new EngineError("startup_timeout", MESSAGES.startup_timeout);
      }
    }
  }

  #headers(extra = {}) { return { Authorization: `Bearer ${this.key}`, ...extra }; }

  // Explains why the process ended, from its exit code and its output (during this image only, so an
  // earlier out-of-memory message does not explain a later crash).
  #exitError(r, starting) {
    const out = starting ? this.tail : this.jobOutput;
    if (r.error) return new EngineError("engine_missing", MESSAGES.engine_missing);
    const code = r.code === null ? null : r.code >>> 0;
    if (code === STATUS_DLL_NOT_FOUND) return new EngineError("engine_missing_dll", MESSAGES.engine_missing_dll);
    if (/address already in use|bind.*fail|failed to bind|EADDRINUSE/i.test(out) && starting) return new EngineError("port_in_use", "port in use");
    if (DRIVER_RE.test(out)) return new EngineError("driver", MESSAGES.driver);
    if (OOM_RE.test(out)) return new EngineError("out_of_memory", MESSAGES.out_of_memory);
    if (MODEL_RE.test(out)) return new EngineError("model_invalid", MESSAGES.model_invalid);
    return new EngineError("worker_crashed", starting ? "The image engine stopped while starting. Copy diagnostics and send them to support." : MESSAGES.worker_crashed);
  }

  #died(r) {
    const job = this.job;
    this.child = null; this.ready = null; this.info = null; this.job = null;
    if (job) { job.error = this.#fail(this.#exitError(r, false)); job.reject(job.error); }
  }

  async #call(method, url, body) {
    const res = await fetch(this.base + url, {
      method, headers: this.#headers(body ? { "Content-Type": "application/json" } : {}),
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    return { status: res.status, json, text };
  }

  // Generates one image. Resolves to { png: Buffer, seed, seconds }.
  generate(params, { onEvent, vaeTiling = false } = {}) {
    const body = {
      prompt: params.prompt, negative_prompt: "", width: params.width, height: params.height, seed: params.seed,
      batch_count: 1, sample_params: { sample_steps: params.steps, guidance: { txt_cfg: 1.0 } },
      vae_tiling_params: { enabled: !!vaeTiling }, output_format: "png", embed_image_metadata: false,
    };
    // A style model (LoRA) is named by file name; the file is in the engine's --lora-model-dir.
    if (params.lora?.length) body.lora = params.lora.map((l) => ({ path: l.path, multiplier: l.multiplier ?? 1 }));
    // Image to image: the starting picture (a PNG the size of the result) and how much of it is redrawn.
    if (params.initImage) { body.init_image = params.initImage.toString("base64"); body.strength = params.strength; }
    return this.#submit("img_gen", body, onEvent, (j, seconds) => {
      const b64 = j.result?.images?.[0]?.b64_json;
      if (!b64) throw new EngineError("worker_crashed", "The image engine finished without an image.");
      return { png: Buffer.from(b64, "base64"), seed: params.seed, seconds };
    });
  }

  // Generates one video clip from text, as an MJPG AVI (every frame a JPEG; see avi.cjs).
  // `recipe` is the video model's sampling setup from the manifest. Resolves to
  // { avi: Buffer, fps, frames, seed, seconds }.
  generateVideo(params, { onEvent, recipe }) {
    const body = {
      prompt: params.prompt, negative_prompt: "", width: params.width, height: params.height, seed: params.seed,
      video_frames: params.frames, fps: params.fps,
      sample_params: { sample_method: recipe.sampler, sample_steps: recipe.steps, custom_sigmas: recipe.sigmas, guidance: { txt_cfg: 1.0 } },
      lora: recipe.lora ? [{ path: recipe.lora, multiplier: 1 }] : [],
      vae_tiling_params: { enabled: true }, output_format: "avi",
    };
    return this.#submit("vid_gen", body, onEvent, (j, seconds) => {
      const r = j.result;
      if (!r?.b64_json) throw new EngineError("worker_crashed", "The video engine finished without a clip.");
      if (r.output_format && r.output_format !== "avi") throw new EngineError("worker_crashed", `The video engine returned ${r.output_format} instead of AVI.`);
      return { avi: Buffer.from(r.b64_json, "base64"), fps: Number(r.fps) || params.fps, frames: Number(r.frame_count) || null, seed: params.seed, seconds };
    });
  }

  async #submit(kind, body, onEvent, extract) {
    if (this.job) throw new EngineError("busy", "Something is already being generated.");
    let rejectJob;
    const died = new Promise((_, reject) => { rejectJob = reject; });
    const job = { id: null, cancel: false, reject: rejectJob };
    this.job = job;
    died.catch(() => {});
    try {
      await Promise.race([this.start(), died]);
      return await Promise.race([this.#run(job, kind, body, onEvent, extract), died]);
    } catch (err) {
      if (err.code) throw this.#fail(err);
      // Lost the connection: usually the engine died. Wait briefly for it to exit so the error says why,
      // and so the next request starts a fresh engine instead of talking to the dead one.
      const child = this.child;
      if (child && !job.error) await Promise.race([new Promise((r) => child.once("close", r)), sleep(3000)]);
      throw job.error || this.#fail(new EngineError("worker_crashed", MESSAGES.worker_crashed));
    } finally {
      if (this.job === job) this.job = null;
    }
  }

  async #run(job, kind, body, onEvent, extract) {
    const t0 = Date.now();
    const what = kind === "vid_gen" ? "clip" : "image";
    this.jobOutput = "";
    this.jobTimes = "";
    onEvent?.({ event: "stage", stage: "starting" });
    const sub = await this.#call("POST", `/sdcpp/v1/${kind}`, body);
    if (sub.status === 503) throw new EngineError("model_invalid", MESSAGES.model_invalid);
    if (sub.status === 429) throw new EngineError("busy", "The engine is busy. Try again in a moment.");
    if (sub.status === 400) throw new EngineError("bad_params", `The engine rejected the request: ${sub.json?.error || sub.text.slice(0, 200)}`);
    if (sub.status !== 202 && sub.status !== 200 || !sub.json?.id) throw new EngineError("worker_crashed", `The engine returned an unexpected answer (HTTP ${sub.status}).`);
    job.id = sub.json.id;
    if (job.cancel) await this.#call("POST", `/sdcpp/v1/jobs/${job.id}/cancel`).catch(() => {});
    let last = "", sampled = false;
    for (;;) {
      await sleep(this.pollMs);
      const r = await this.#call("GET", `/sdcpp/v1/jobs/${job.id}`);
      if (r.status !== 200 || !r.json) throw new EngineError("worker_crashed", `Lost track of the ${what} job (HTTP ${r.status}).`);
      const j = r.json;
      let ev = mapProgress(j.progress);
      if (ev?.event === "progress" && ev.stage === "generating") sampled = true;
      // The VAE (or the video decoder) loads after sampling: that is part of finishing, even once its load is complete.
      else if (sampled && (ev?.stage === "loading" || ev?.stage === "generating")) ev = { event: "stage", stage: "finishing" };
      // A video job loads the text encoder, then the video model: keep saying "loading" between the two
      // instead of flicking to "drawing" and back.
      else if (kind === "vid_gen" && ev?.event === "stage" && ev.stage === "generating") ev = { event: "stage", stage: "loading" };
      if (ev) { const k = JSON.stringify(ev); if (k !== last) { last = k; onEvent?.(ev); } }
      if (j.status === "completed") return extract(j, (Date.now() - t0) / 1000);
      if (j.status === "cancelled") throw new EngineError("cancelled", "Generation cancelled.");
      if (j.status === "failed") {
        const msg = `${j.error?.code || ""} ${j.error?.message || ""}`.trim();
        this.log?.warn(`engine: job failed: ${msg}`);
        if (job.cancel || j.error?.code === "cancelled") throw new EngineError("cancelled", "Generation cancelled.");
        const text = msg + "\n" + this.jobOutput.slice(-4000);
        if (OOM_RE.test(text)) throw new EngineError("out_of_memory", MESSAGES.out_of_memory);
        if (DRIVER_RE.test(text)) throw new EngineError("driver", MESSAGES.driver);
        if (MODEL_RE.test(text)) throw new EngineError("model_invalid", MESSAGES.model_invalid);
        throw new EngineError("generation_failed", `The ${what} could not be generated${j.error?.message ? `: ${j.error.message}` : "."}`);
      }
    }
  }

  cancel() {
    const job = this.job;
    if (!job) return;
    job.cancel = true;
    if (job.id && this.base) this.#call("POST", `/sdcpp/v1/jobs/${job.id}/cancel`).catch(() => {});
  }

  get busy() { return !!this.job; }

  // Resolves once the process has exited, so callers can safely replace engine or model files.
  stop() {
    const c = this.child;
    if (!c) return Promise.resolve();
    return new Promise((resolve) => {
      c.once("close", () => resolve());
      try { c.kill(); } catch {}
      setTimeout(() => { try { c.kill("SIGKILL"); } catch {} setTimeout(resolve, 500); }, 3000).unref();
    });
  }
}

// Seconds spent per stage, read from the engine's own output ("sample completed in 31.32 s").
function stageTimes(text) {
  const grab = (name) => {
    const all = [...String(text || "").matchAll(new RegExp(`${name} completed in ([\\d.]+) (ms|s)\\b`, "g"))];
    if (!all.length) return null;
    const m = all[all.length - 1];
    const v = Number(m[1]) / (m[2] === "ms" ? 1000 : 1);
    return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
  };
  return { prompt: grab("encode_prompt"), sampling: grab("sample"), decode: grab("vae_decode") };
}

module.exports = { Engine, EngineError, mapProgress, stageTimes, MESSAGES };
