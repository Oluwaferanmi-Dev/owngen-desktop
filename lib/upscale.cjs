// Makes a picture four times larger with the ESRGAN model, using the engine's command-line tool
// (sd-cli, which ships in the same download as sd-server). It runs one picture at a time, as its own
// short-lived process, in tiles so that it fits on small graphics cards.
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

class UpscaleError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const OOM_RE = /out of memory|cudaMalloc failed|failed to allocate|alloc_tensor_range|ErrorOutOfDeviceMemory|not enough memory/i;
const DRIVER_RE = /CUDA driver version is insufficient|no CUDA-capable device|cudaGetDeviceCount|no kernel image is available/i;
const STATUS_DLL_NOT_FOUND = 0xc0000135;

// The command-line tool sits next to sd-server in the engine folder.
function cliPath(serverExe) {
  const dir = path.dirname(serverExe);
  const ext = path.extname(serverExe);
  return path.join(dir, "sd-cli" + ext);
}

class Upscaler {
  constructor({ exe, prefixArgs = [], cwd, env = {}, log, tmpDir, tile = 128 }) {
    Object.assign(this, { exe, prefixArgs, cwd, env, log, tmpDir, tile });
    this.child = null;
    this.cancelled = false;
  }

  get busy() { return !!this.child; }

  cancel() {
    this.cancelled = true;
    try { this.child?.kill(); } catch {}
  }

  // Resolves to { png: Buffer, seconds }. `model` is the path of the ESRGAN file.
  async run(input, { model, onProgress } = {}) {
    if (this.child) throw new UpscaleError("busy", "Something is already being upscaled.");
    if (!this.prefixArgs.length && !fs.existsSync(this.exe)) {
      throw new UpscaleError("engine_missing", "The upscaler is missing from the image engine. Choose Repair setup to download the engine again.");
    }
    this.cancelled = false;
    const dir = path.join(this.tmpDir, "upscale-" + crypto.randomBytes(4).toString("hex"));
    await fsp.mkdir(dir, { recursive: true });
    const inFile = path.join(dir, "in.png"), outFile = path.join(dir, "out.png");
    const t0 = Date.now();
    try {
      await fsp.writeFile(inFile, input);
      const args = [...this.prefixArgs, "-M", "upscale", "--upscale-model", model, "--upscale-repeats", "1",
        "--upscale-tile-size", String(this.tile), "-i", inFile, "-o", outFile];
      this.log?.info(`upscale: starting ${path.basename(this.exe)}`);
      let out = "";
      const code = await new Promise((resolve, reject) => {
        let child;
        try { child = spawn(this.exe, args, { cwd: this.cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...this.env } }); }
        catch { return reject(new UpscaleError("engine_missing", "The upscaler could not be started. Choose Repair setup.")); }
        this.child = child;
        const onData = (d) => {
          const s = d.toString("utf8");
          out = (out + s).slice(-8000);
          // The tool draws a progress bar per tile: "| 3/49 - 11.0s/it".
          const m = [...s.matchAll(/\|\s*(\d+)\/(\d+)\s*-/g)].pop();
          if (m && onProgress) onProgress({ step: Number(m[1]), total: Number(m[2]) });
          for (const line of s.split(/[\r\n]+/)) {
            const t = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trim();
            if (t && !/\|\s*\d+\/\d+|[█▏▎▍▌▋▊▉]/.test(t)) this.log?.info("upscale: " + t.slice(0, 400));
          }
        };
        child.stdout.on("data", onData);
        child.stderr.on("data", onData);
        child.on("error", () => reject(new UpscaleError("engine_missing", "The upscaler could not be started. Choose Repair setup.")));
        child.on("close", (c, signal) => resolve(signal ? null : c));
      }).finally(() => { this.child = null; });
      if (this.cancelled) throw new UpscaleError("cancelled", "Upscaling cancelled.");
      const status = code === null ? null : code >>> 0;
      if (status === STATUS_DLL_NOT_FOUND) throw new UpscaleError("engine_missing_dll", "The image engine could not start because a Windows file is missing. Install the Microsoft Visual C++ Redistributable (x64), then try again.");
      if (status !== 0 || !fs.existsSync(outFile)) {
        if (DRIVER_RE.test(out)) throw new UpscaleError("driver", "The image engine cannot use your GPU. Install the latest NVIDIA driver from nvidia.com, restart your PC, then try again.");
        if (OOM_RE.test(out)) throw new UpscaleError("out_of_memory", "Your GPU ran out of memory while enlarging this picture. Close other apps that use the GPU, then try again.");
        this.log?.warn(`upscale: failed (code ${code}); last output: ${out.slice(-600).trim()}`);
        throw new UpscaleError("upscale_failed", "The picture could not be enlarged. Copy diagnostics and send them to support.");
      }
      return { png: await fsp.readFile(outFile), seconds: (Date.now() - t0) / 1000 };
    } finally {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

module.exports = { Upscaler, UpscaleError, cliPath };
