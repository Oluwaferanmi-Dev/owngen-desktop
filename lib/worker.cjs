// Manages the long-lived Python generation worker (see engine.py for the protocol).
const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");

class EngineError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

class EngineWorker extends EventEmitter {
  constructor({ python, engine, cwd, env = {}, log, startupMs = 300000 }) {
    super();
    Object.assign(this, { python, engine, cwd, env, log, startupMs });
    this.child = null;
    this.ready = null;      // promise for the ready info
    this.info = null;
    this.pending = new Map();
    this.nextId = 1;
    this.stderrTail = "";
    this.lastError = null;  // { code, message, at } of the most recent failure, for diagnostics
    this.killReason = null;
  }

  #fail(err) {
    this.lastError = { code: err.code, message: err.message, at: new Date().toISOString() };
    return err;
  }

  start() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(this.python, [this.engine], {
          cwd: this.cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
          env: { ...process.env, HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1", HF_HUB_DISABLE_TELEMETRY: "1",
            PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1", ...this.env },
        });
      } catch (e) { return reject(new EngineError("runtime_missing", "The bundled Python runtime could not be started.")); }
      this.child = child;
      this.killReason = null;
      const started = Date.now();
      const timer = setTimeout(() => {
        this.killReason = `no "ready" after ${Math.round(this.startupMs / 1000)}s`;
        this.log?.warn(`engine startup timed out (${this.killReason}); last output: ${this.stderrTail.slice(-1500).trim() || "(none)"}`);
        reject(this.#fail(new EngineError("startup_timeout", "The image engine took too long to start. Copy diagnostics and send them to support.")));
        child.kill();
      }, this.startupMs);
      let buf = "";
      child.stdout.on("data", (d) => {
        buf += d.toString("utf8");
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          if (line.trim()) this.#onLine(line, resolve, timer);
        }
      });
      child.stderr.on("data", (d) => {
        const s = d.toString("utf8");
        this.stderrTail = (this.stderrTail + s).slice(-4000);
        for (const line of s.split(/\r?\n/)) if (line.trim()) this.log?.info("engine: " + line.trimEnd().slice(0, 1000));
      });
      child.on("error", () => { clearTimeout(timer); reject(this.#fail(new EngineError("runtime_missing", "The bundled Python runtime could not be started. Re-extract OwnGen from the original download."))); this.#died(); });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        if (!this.info) {  // no-op if the startup timer already rejected
          const err = new EngineError("worker_crashed", "The image engine stopped during startup.");
          reject(this.killReason ? err : this.#fail(err));
        }
        const why = this.killReason ? `killed: ${this.killReason}` : signal ? `signal ${signal}` : `code ${code}`;
        this.log?.warn(`engine exited (${why}) after ${Math.round((Date.now() - started) / 1000)}s`);
        this.#died();
      });
      child.stdin.on("error", () => {});
    });
    this.ready.catch(() => {});
    return this.ready;
  }

  #onLine(line, resolveReady, timer) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.event === "ready") { clearTimeout(timer); this.info = msg; resolveReady(msg); return; }
    if (msg.event === "fatal") { this.log?.warn(`engine fatal: ${msg.code}`); this.#fail(new EngineError(msg.code, msg.message || msg.code)); return; }
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    if (msg.event === "done" || msg.event === "loaded") { this.pending.delete(msg.id); entry.resolve(msg); }
    else if (msg.event === "error") { this.pending.delete(msg.id); entry.reject(this.#fail(new EngineError(msg.code, msg.message))); }
    else entry.onEvent?.(msg);
  }

  #died() {
    const oom = /out of memory/i.test(this.stderrTail);
    for (const [, e] of this.pending) {
      e.reject(this.#fail(new EngineError(oom ? "out_of_memory" : "worker_crashed",
        oom ? "Your GPU ran out of memory. Try a smaller size or fewer steps, and close other GPU apps."
            : "The image engine stopped unexpectedly. This is usually a GPU driver or memory problem. Try again.")));
    }
    this.pending.clear();
    this.child = null; this.ready = null; this.info = null;
  }

  async request(msg, onEvent) {
    await this.start();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onEvent });
      this.child.stdin.write(JSON.stringify({ ...msg, id }) + "\n");
    });
  }

  load(onEvent) { return this.request({ cmd: "load" }, onEvent); }
  generate(params, output, onEvent) { return this.request({ cmd: "generate", params, output }, onEvent); }
  generateVideo(params, output, poster, onEvent) { return this.request({ cmd: "generate_video", params, output, poster }, onEvent); }
  cancel() { this.child?.stdin.write(JSON.stringify({ cmd: "cancel" }) + "\n"); }
  get busy() { return this.pending.size > 0; }

  // Resolves once the process has exited, so callers can safely touch model files.
  stop() {
    const c = this.child;
    if (!c) return Promise.resolve();
    return new Promise((resolve) => {
      c.once("close", resolve);
      this.killReason = "stopped by the app";
      try { c.stdin.write(JSON.stringify({ cmd: "shutdown" }) + "\n"); } catch {}
      setTimeout(() => { c.kill(); setTimeout(resolve, 500); }, 2000).unref();
    });
  }
}

module.exports = { EngineWorker, EngineError };
