// First-run setup: hardware + disk checks, GPU libraries, model download and verification.
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { downloadFile, hashFile } = require("./download.cjs");
const store = require("./store.cjs");

const GB = 1024 ** 3;
const LIBS_VERSION = 1; // bump when the pinned package set below changes
const TORCH_INDEX = "https://download.pytorch.org/whl/cu118";
const TORCH_PACKAGES = ["torch==2.5.1", "torchvision==0.20.1"];
const OTHER_PACKAGES = ["diffusers==0.32.2", "transformers==4.48.3", "accelerate==1.3.0",
  "huggingface_hub==0.28.1", "safetensors==0.5.3", "numpy==1.26.4", "Pillow==10.4.0"];
const LIBS_NEED_BYTES = 6 * GB;     // wheels + installed size, with headroom
const VIDEO_PACKAGES = ["imageio-ffmpeg==0.8.2"];   // MP4 encoder (bundles an ffmpeg binary; see docs/VIDEO_PLAN.md)
const VIDEO_VERSION = 1;

class SetupError extends Error {
  constructor(message, code = "setup_failed") { super(message); this.code = code; }
}

function create({ paths, hardware, log }) {
  const manifest = () => store.read(paths.manifest, null);
  let running = null;
  let forceReinstall = false;

  function librariesReady() {
    const m = store.read(paths.librariesMarker, null);
    return !!m && m.version === LIBS_VERSION;
  }

  function missingModelFiles() {
    const m = manifest();
    if (!m) return [];
    return m.files.filter((f) => {
      try { return fs.statSync(path.join(paths.model, f.path)).size !== f.size; } catch { return true; }
    });
  }

  function modelReady() {
    const marker = store.read(paths.modelMarker, null);
    const m = manifest();
    return !!marker && !!m && marker.revision === m.revision && missingModelFiles().length === 0;
  }

  function state() {
    return { libraries: librariesReady(), model: modelReady(), ready: librariesReady() && modelReady() };
  }

  function pip(args, { signal, onLine }) {
    return new Promise((resolve, reject) => {
      const child = spawn(paths.python, ["-m", "pip", "install", "--no-cache-dir", "--disable-pip-version-check", "--no-warn-script-location",
        "--progress-bar", "off", "--retries", "5", "--timeout", "30", ...args],
        { cwd: paths.root, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
      const abort = () => child.kill();
      signal?.addEventListener("abort", abort, { once: true });
      let tail = "";
      const feed = (buf) => {
        for (const line of buf.toString("utf8").split(/\r?\n/)) {
          if (!line.trim()) continue;
          tail = (tail + "\n" + line).slice(-1500);
          onLine(line);
        }
      };
      child.stdout.on("data", feed);
      child.stderr.on("data", feed);
      child.on("error", (e) => reject(new SetupError(`Could not start the bundled Python runtime (${e.code || e.message}). Re-extract OwnGen from the original download.`, "runtime_missing")));
      child.on("close", (code) => {
        signal?.removeEventListener("abort", abort);
        if (signal?.aborted) return reject(new SetupError("Setup cancelled.", "cancelled"));
        if (code === 0) return resolve();
        const network = /(ConnectionError|Max retries|timed out|Temporary failure|Name or service|getaddrinfo|SSL)/i.test(tail);
        reject(new SetupError(network
          ? "Could not reach the download server. Check your internet connection and try again."
          : `Installing the GPU libraries failed (code ${code}). Details are in the log.`, network ? "network" : "pip_failed"));
      });
    });
  }

  function runPython(args) {
    return new Promise((resolve, reject) => {
      const child = spawn(paths.python, args, { cwd: paths.root, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(out.trim().slice(-500)))));
    });
  }

  // Repair: re-verify the model by hash and the libraries by importing them. Anything bad is redone.
  async function prepareRepair(emit) {
    log.info("repair requested");
    fs.rmSync(paths.modelMarker, { force: true });
    const m = manifest();
    for (const f of m ? m.files : []) {
      const file = path.join(paths.model, f.path);
      if (!fs.existsSync(file)) continue;
      emit({ type: "step", id: "hardware", status: "active", detail: `Verifying ${f.path}…` });
      if ((await hashFile(file)) !== f.sha256) { log.warn(`repair: ${f.path} is corrupt, removing`); fs.rmSync(file, { force: true }); }
    }
    try {
      await runPython(["-c", "import torch,diffusers,PIL"]);
    } catch {
      log.warn("repair: libraries failed to import, reinstalling");
      fs.rmSync(paths.librariesMarker, { force: true });
      forceReinstall = true;
    }
  }

  async function run({ emit, signal, repair = false }) {
    if (running) throw new SetupError("Setup is already running.");
    running = true;
    const step = (id, status, detail = "") => emit({ type: "step", id, status, detail });
    try {
      if (repair) await prepareRepair(emit);

      // 1. hardware
      step("hardware", "active", "Checking your graphics card…");
      const hw = await hardware.probe();
      if (!hw.ok) { step("hardware", "error", "Not supported"); throw new SetupError(hw.detail, hw.status); }
      step("hardware", "done", hw.detail);

      // 2. disk
      step("disk", "active", "Checking free disk space…");
      const m = manifest();
      if (!m) throw new SetupError("The model manifest is missing. Reinstall OwnGen.", "manifest_missing");
      const needLibs = !librariesReady();
      const needModelBytes = missingModelFiles().reduce((n, f) => n + f.size, 0);
      const need = (needLibs ? LIBS_NEED_BYTES : 0) + needModelBytes + GB;
      const free = hardware.freeBytes(paths.root);
      if (free !== null && free < need) {
        const msg = `OwnGen needs about ${(need / GB).toFixed(1)} GB of free space on this drive but only ${(free / GB).toFixed(1)} GB is available. Free up space or move the OwnGen folder to another drive.`;
        step("disk", "error", "Not enough space");
        throw new SetupError(msg, "disk_space");
      }
      step("disk", "done", free === null ? "OK" : `${(free / GB).toFixed(0)} GB free`);

      // 3. libraries
      if (!needLibs) {
        step("libraries", "done", "Already installed");
      } else {
        step("libraries", "active", "Downloading GPU libraries (about 3 GB)…");
        let attempts = 0;
        for (;;) {
          try {
            const onLine = (line) => {
              log.info("pip: " + line);
              emit({ type: "log", line });
              const d = /^(Downloading|Collecting|Installing collected)/.exec(line);
              if (d) step("libraries", "active", line.length > 90 ? line.slice(0, 90) + "…" : line);
            };
            const force = forceReinstall ? ["--force-reinstall"] : [];
            await pip([...force, "--index-url", TORCH_INDEX, ...TORCH_PACKAGES], { signal, onLine });
            await pip([...force, ...OTHER_PACKAGES], { signal, onLine });
            break;
          } catch (err) {
            if (err.code !== "network" || ++attempts >= 3) { step("libraries", "error", "Installation failed"); throw err; }
            step("libraries", "active", `Connection problem, retrying (${attempts}/2)…`);
            await new Promise((r) => setTimeout(r, 3000));
          }
        }
        step("libraries", "active", "Checking the GPU libraries…");
        try {
          const out = await runPython(["-c", "import torch,diffusers,PIL;print(torch.__version__,torch.cuda.is_available())"]);
          log.info("libs check: " + out);
          if (!/True$/.test(out)) throw new SetupError("The GPU libraries installed, but PyTorch cannot use your GPU. Update your NVIDIA driver and restart your PC.", "cuda_unavailable");
        } catch (err) {
          const dll = /DLL load failed|WinError 126|fbgemm|vcruntime|msvcp/i.test(String(err.message));
          const e = err instanceof SetupError ? err
            : dll ? new SetupError("Windows is missing a component that the GPU libraries need. Install the \"Microsoft Visual C++ Redistributable (x64)\" from microsoft.com, restart your PC, then choose Try again.", "vc_redist_missing")
            : new SetupError("The GPU libraries did not pass the check: " + String(err.message).slice(-200), "libs_invalid");
          step("libraries", "error", "Check failed");
          throw e;
        }
        forceReinstall = false;
        store.write(paths.librariesMarker, { version: LIBS_VERSION, installedAt: new Date().toISOString() });
        step("libraries", "done", "Installed");
      }

      // 4. model
      const todo = missingModelFiles();
      const total = todo.reduce((n, f) => n + f.size, 0);
      if (!todo.length && fs.existsSync(paths.modelMarker)) {
        step("model", "done", "Already installed");
      } else {
        step("model", "active", "Downloading the image model (about 2.7 GB)…");
        fs.mkdirSync(paths.model, { recursive: true });
        let done = 0;
        const samples = [];
        for (const f of todo) {
          let counted = 0;
          await downloadFile(m.url + f.path, path.join(paths.model, f.path), {
            size: f.size, sha256: f.sha256, signal,
            onBytes: (delta) => {
              done += delta; counted += delta;
              const now = Date.now();
              samples.push([now, done]);
              while (samples.length > 1 && now - samples[0][0] > 5000) samples.shift();
              const speed = samples.length > 1 ? (done - samples[0][1]) / ((now - samples[0][0]) / 1000) : 0;
              emit({ type: "progress", id: "model", fraction: total ? done / total : 1,
                detail: `${(done / GB).toFixed(2)} of ${(total / GB).toFixed(2)} GB` + (speed > 0 ? ` · ${(speed / 1e6).toFixed(1)} MB/s` : "") });
            },
          }).catch((err) => {
            const msg = err.message === "Cancelled" ? "Setup cancelled." : `Model download failed: ${err.message}. Your progress is saved; try again to resume.`;
            step("model", "error", "Download interrupted");
            throw new SetupError(msg, err.message === "Cancelled" ? "cancelled" : "download_failed");
          });
        }
        store.write(paths.modelMarker, { revision: m.revision, license: m.license, installedAt: new Date().toISOString() });
        step("model", "done", "Installed");
      }
      emit({ type: "complete" });
    } catch (err) {
      if (!(err instanceof SetupError)) err = new SetupError(err.message || String(err));
      log.error(`setup failed [${err.code}]: ${err.message}`);
      emit({ type: "failed", code: err.code, message: err.message });
      throw err;
    } finally {
      running = false;
    }
  }

  // ---------------------------------------------------------------- video add-on (Labs)
  const videoManifest = () => store.read(paths.videoManifest, null);
  function missingVideoFiles() {
    const m = videoManifest();
    if (!m) return [];
    return m.files.filter((f) => {
      try { return fs.statSync(path.join(paths.video, f.path)).size !== f.size; } catch { return true; }
    });
  }
  function videoState() {
    const marker = store.read(paths.videoMarker, null);
    const m = videoManifest();
    const installed = !!marker && !!m && marker.version === VIDEO_VERSION && marker.revision === m.revision && missingVideoFiles().length === 0;
    const bytes = m ? m.files.reduce((n, f) => n + f.size, 0) : 0;
    return { installed, downloadBytes: bytes };
  }

  async function runVideo({ emit, signal, repair = false }) {
    if (running) throw new SetupError("Setup is already running.");
    if (!state().ready) throw new SetupError("Finish the main setup first.", "not_ready");
    running = true;
    const step = (id, status, detail = "") => emit({ type: "step", id, status, detail });
    try {
      const m = videoManifest();
      if (!m) throw new SetupError("The video manifest is missing. Reinstall OwnGen.", "manifest_missing");
      fs.rmSync(paths.videoMarker, { force: true });
      if (repair) {
        for (const f of m.files) {
          const file = path.join(paths.video, f.path);
          if (fs.existsSync(file) && (await hashFile(file)) !== f.sha256) fs.rmSync(file, { force: true });
        }
      }
      step("v-disk", "active", "Checking free disk space…");
      const need = missingVideoFiles().reduce((n, f) => n + f.size, 0) + 0.5 * GB;
      const free = hardware.freeBytes(paths.root);
      if (free !== null && free < need) {
        step("v-disk", "error", "Not enough space");
        throw new SetupError(`The video add-on needs about ${(need / GB).toFixed(1)} GB of free space but only ${(free / GB).toFixed(1)} GB is available.`, "disk_space");
      }
      step("v-disk", "done", free === null ? "OK" : `${(free / GB).toFixed(0)} GB free`);

      step("v-encoder", "active", "Installing the video encoder…");
      let encoderOk = false;
      if (!repair) { try { await runPython(["-c", "import imageio_ffmpeg;imageio_ffmpeg.get_ffmpeg_exe()"]); encoderOk = true; } catch {} }
      if (!encoderOk) {
        try {
          await pip([...(repair ? ["--force-reinstall"] : []), ...VIDEO_PACKAGES], { signal, onLine: (line) => { log.info("pip: " + line); emit({ type: "log", line }); } });
          await runPython(["-c", "import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())"]);
        } catch (err) {
          step("v-encoder", "error", "Installation failed");
          throw err instanceof SetupError ? err : new SetupError("The video encoder did not pass its check: " + String(err.message).slice(-200), "encoder_invalid");
        }
      }
      step("v-encoder", "done", "Installed");

      const todo = missingVideoFiles();
      const total = todo.reduce((n, f) => n + f.size, 0);
      step("v-model", "active", "Downloading the motion model (about 1.7 GB)…");
      fs.mkdirSync(paths.video, { recursive: true });
      let done = 0;
      for (const f of todo) {
        await downloadFile(m.url + f.path, path.join(paths.video, f.path), {
          size: f.size, sha256: f.sha256, signal,
          onBytes: (d) => { done += d; emit({ type: "progress", id: "v-model", fraction: total ? done / total : 1, detail: `${(done / GB).toFixed(2)} of ${(total / GB).toFixed(2)} GB` }); },
        }).catch((err) => {
          const cancelled = err.message === "Cancelled";
          step("v-model", "error", "Download interrupted");
          throw new SetupError(cancelled ? "Setup cancelled." : `Video model download failed: ${err.message}. Try again to resume.`, cancelled ? "cancelled" : "download_failed");
        });
      }
      store.write(paths.videoMarker, { version: VIDEO_VERSION, revision: m.revision, license: m.license, installedAt: new Date().toISOString() });
      step("v-model", "done", "Installed");
      emit({ type: "complete" });
    } catch (err) {
      if (!(err instanceof SetupError)) err = new SetupError(err.message || String(err));
      log.error(`video setup failed [${err.code}]: ${err.message}`);
      emit({ type: "failed", code: err.code, message: err.message });
      throw err;
    } finally {
      running = false;
    }
  }

  return { state, run, isRunning: () => !!running, missingModelFiles, videoState, runVideo };
}

module.exports = { create, SetupError, LIBS_VERSION };
