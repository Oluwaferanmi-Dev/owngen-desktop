// First-run setup: hardware and disk checks, the image engine (stable-diffusion.cpp for CUDA 12),
// then the model files for this PC's tier (see engine-manifest.json). Everything is pinned by
// size and SHA-256, downloads resume after interruptions, and Repair re-checks every file.
const fs = require("node:fs");
const path = require("node:path");
const { downloadFile, hashFile } = require("./download.cjs");
const { extract, fileCrc } = require("./unzip.cjs");
const store = require("./store.cjs");

const GB = 1e9;
const HEADROOM = 1 * GB;

class SetupError extends Error {
  constructor(message, code = "setup_failed") { super(message); this.code = code; }
}

const gb = (n) => (n >= 0.1 * GB ? `${(n / GB).toFixed(n >= 10 * GB ? 0 : 1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
const amount = (n, total) => (total >= 0.1 * GB ? `${(n / GB).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} MB`);

function create({ paths, hardware, log }) {
  const manifest = () => store.read(paths.manifest, null);
  let running = false;

  function tierFiles(tier, m = manifest()) {
    const t = m?.tiers?.[tier];
    if (!t) return [];
    const keys = [...new Set([t.diffusion, t.llm, t.vae, m.safety])];
    return keys.map((k) => ({ key: k, ...m.files[k] }));
  }
  // The optional Video pack: only downloaded when the user asks for it (Create → Video).
  function videoFiles(m = manifest()) {
    const v = m?.video;
    if (!v) return [];
    return [...new Set([v.diffusion, v.t5, v.tae, v.lora])].map((k) => ({ key: k, ...m.files[k] }));
  }
  let videoRunning = false;
  const filePath = (f) => path.join(paths.models, f.path);
  const sizeOk = (file, size) => { try { return fs.statSync(file).size === size; } catch { return false; } };
  const missingModelFiles = (tier) => tierFiles(tier).filter((f) => !sizeOk(filePath(f), f.size));

  function engineReady() {
    if (paths.serverOverride) return true;
    const m = manifest();
    const marker = store.read(paths.engineMarker, null);
    if (!m || !marker || marker.release !== m.engine.release || !Array.isArray(marker.files)) return false;
    return fs.existsSync(paths.server) && marker.files.every((f) => sizeOk(path.join(paths.engine, f.path), f.size));
  }

  function state(tier) {
    const m = manifest();
    const engine = engineReady();
    const model = !!m && tierFiles(tier, m).length > 0 && missingModelFiles(tier).length === 0;
    return {
      engine, model, ready: engine && model, tier,
      downloadBytes: {
        engine: engine || !m ? 0 : m.engine.archives.reduce((n, a) => n + a.size, 0),
        model: missingModelFiles(tier).reduce((n, f) => n + f.size, 0),
      },
    };
  }

  // Model arguments for sd-server for a tier (relative to the models folder).
  function engineArgs(tier) {
    const m = manifest();
    const t = m?.tiers?.[tier];
    if (!t) return [];
    const p = (k) => path.join(paths.models, m.files[k].path);
    const args = ["--diffusion-model", p(t.diffusion), "--llm", p(t.llm), "--vae", p(t.vae), "--offload-to-cpu", "--attn-type", "off,diffusion=flash"];
    // Style models (LoRAs) are found by file name in one folder, which only holds files OwnGen put there.
    // The engine restarts when this changes (Engine.configure), so a newly downloaded style works on the next picture.
    if (styleList().some((x) => x.installed)) args.push("--lora-model-dir", path.join(paths.models, path.dirname(m.files[Object.values(m.styles)[0].file].path)));
    return args;
  }
  const tierInfo = (tier) => manifest()?.tiers?.[tier] || null;

  // Optional extras, each downloaded only when the user asks: the picture enlarger (ESRGAN) and the style models (LoRAs).
  function upscaleInfo() {
    const m = manifest();
    const u = m?.upscale;
    if (!u || !m.files?.[u.file]) return null;
    const f = m.files[u.file];
    const installed = sizeOk(filePath(f), f.size);
    return { id: "upscale", name: u.name, model: filePath(f), tile: u.tile || 128, factor: u.factor || 4, installed,
      installing: extraRunning === "upscale", totalBytes: f.size, downloadBytes: installed ? 0 : f.size };
  }
  function styleList() {
    const m = manifest();
    return Object.entries(m?.styles || {}).filter(([, v]) => m.files?.[v.file]).map(([key, v]) => {
      const f = m.files[v.file];
      const installed = sizeOk(filePath(f), f.size);
      return { key, id: `style:${key}`, label: v.label, trigger: v.trigger, multiplier: v.multiplier ?? 1, file: path.basename(f.path), installed,
        installing: extraRunning === `style:${key}`, totalBytes: f.size, downloadBytes: installed ? 0 : f.size };
    });
  }
  function extraFiles(id) {
    const m = manifest();
    if (id === "upscale") return m?.upscale && m.files?.[m.upscale.file] ? [{ key: m.upscale.file, ...m.files[m.upscale.file] }] : [];
    const style = /^style:(.+)$/.exec(id || "");
    const v = style && Object.prototype.hasOwnProperty.call(m?.styles || {}, style[1]) ? m.styles[style[1]] : null;
    return v && m.files?.[v.file] ? [{ key: v.file, ...m.files[v.file] }] : [];
  }
  let extraRunning = null;
  async function installExtra(id, { emit, signal }) {
    const files = extraFiles(id);
    if (!files.length) throw new SetupError("This add-on is not available.", "not_available");
    if (extraRunning) throw new SetupError("Another download is already running.", "busy");
    if (running || videoRunning) throw new SetupError("Wait for the other download to finish.", "busy");
    extraRunning = id;
    try {
      const todo = files.filter((f) => !sizeOk(filePath(f), f.size));
      const total = todo.reduce((n, f) => n + f.size, 0);
      const free = hardware.freeBytes(paths.root);
      if (free !== null && free < total + HEADROOM) {
        throw new SetupError(`This download needs about ${gb(total + HEADROOM)} of free space on this drive but only ${gb(free)} is available. Free up space, then try again.`, "disk_space");
      }
      if (todo.length) {
        log.info(`add-on ${id}: downloading ${gb(total)}`);
        const onBytes = progressReporter((e) => emit({ ...e, extra: id }), "extra", total, "");
        for (const f of todo) {
          fs.mkdirSync(path.dirname(filePath(f)), { recursive: true });
          await downloadFile(f.url, filePath(f), { size: f.size, sha256: f.sha256, signal, onBytes }).catch((err) => {
            const cancelled = err.message === "Cancelled";
            throw new SetupError(cancelled ? "Download cancelled. Your progress is saved." : `The download failed: ${err.message}. Your progress is saved; try again to resume.`, cancelled ? "cancelled" : "download_failed");
          });
        }
      }
      log.info(`add-on ${id}: installed`);
      emit({ type: "complete", extra: id });
    } catch (err) {
      if (!(err instanceof SetupError)) err = new SetupError(err.message || String(err));
      if (err.code !== "cancelled") log.error(`add-on ${id} failed [${err.code}]: ${err.message}`);
      emit({ type: "failed", code: err.code, message: err.message, extra: id });
      throw err;
    } finally {
      extraRunning = null;
    }
  }

  function videoState() {
    const files = videoFiles();
    const missing = files.filter((f) => !sizeOk(filePath(f), f.size));
    return { offered: files.length > 0, installed: files.length > 0 && missing.length === 0, installing: videoRunning,
      totalBytes: files.reduce((n, f) => n + f.size, 0), downloadBytes: missing.reduce((n, f) => n + f.size, 0) };
  }
  // sd-server arguments for video. The FastWan LoRA is found by name in its folder.
  function videoArgs() {
    const m = manifest();
    const v = m?.video;
    if (!v) return [];
    const p = (k) => path.join(paths.models, m.files[k].path);
    return ["--diffusion-model", p(v.diffusion), "--t5xxl", p(v.t5), "--tae", p(v.tae), "--lora-model-dir", path.dirname(p(v.lora)),
      "--offload-to-cpu", "--attn-type", "off,diffusion=flash"];
  }
  function videoRecipe() {
    const m = manifest();
    const v = m?.video;
    if (!v) return null;
    return { lora: path.basename(m.files[v.lora].path), steps: v.steps, sampler: v.sampler, sigmas: v.sigmas, fps: v.fps, name: v.name };
  }

  // Downloads the Video pack. Progress and the outcome arrive as events, like setup's.
  async function installVideo({ emit, signal }) {
    if (videoRunning) throw new SetupError("The video pack is already downloading.");
    if (running || extraRunning) throw new SetupError("Wait for the other download to finish.", "busy");
    videoRunning = true;
    try {
      const todo = videoFiles().filter((f) => !sizeOk(filePath(f), f.size));
      const total = todo.reduce((n, f) => n + f.size, 0);
      const free = hardware.freeBytes(paths.root);
      if (free !== null && free < total + HEADROOM) {
        throw new SetupError(`The video pack needs about ${gb(total + HEADROOM)} of free space on this drive but only ${gb(free)} is available. Free up space, then try again.`, "disk_space");
      }
      if (todo.length) {
        log.info(`video pack: downloading ${todo.length} file(s), ${gb(total)}`);
        const onBytes = progressReporter(emit, "video", total, "");
        for (const f of todo) {
          fs.mkdirSync(path.dirname(filePath(f)), { recursive: true });
          await downloadFile(f.url, filePath(f), { size: f.size, sha256: f.sha256, signal, onBytes })
            .catch((err) => {
              const cancelled = err.message === "Cancelled";
              throw new SetupError(cancelled ? "Download cancelled. Your progress is saved." : `The video pack download failed: ${err.message}. Your progress is saved; choose Try again to resume.`,
                cancelled ? "cancelled" : "download_failed");
            });
        }
      }
      log.info("video pack: installed");
      emit({ type: "complete" });
    } catch (err) {
      if (!(err instanceof SetupError)) err = new SetupError(err.message || String(err));
      if (err.code !== "cancelled") log.error(`video pack failed [${err.code}]: ${err.message}`);
      emit({ type: "failed", code: err.code, message: err.message });
      throw err;
    } finally {
      videoRunning = false;
    }
  }
  const safetyModel = () => { const m = manifest(); return m ? path.join(paths.models, m.files[m.safety].path) : null; };
  const safetyThreshold = () => manifest()?.safetyThreshold ?? 0.8;

  // Repair: re-check every installed file; anything damaged is removed so the normal steps redo it.
  async function prepareRepair(tier, step) {
    log.info("repair requested");
    const m = manifest();
    const marker = store.read(paths.engineMarker, null);
    if (!paths.serverOverride && marker?.files) {
      step("engine", "active", "Checking the image engine…");
      for (const f of marker.files) {
        const file = path.join(paths.engine, f.path);
        if (!sizeOk(file, f.size) || (f.crc !== undefined && (await fileCrc(file)) !== f.crc)) {
          log.warn(`repair: engine file ${f.path} is damaged; the engine will be downloaded again`);
          fs.rmSync(paths.engineMarker, { force: true });
          break;
        }
      }
    }
    const extra = [...extraFiles("upscale"), ...Object.keys(m?.styles || {}).flatMap((k) => extraFiles(`style:${k}`))];
    for (const f of [...tierFiles(tier, m), ...videoFiles(m), ...extra]) {
      const file = filePath(f);
      if (!fs.existsSync(file)) continue;
      step("model", "active", `Checking ${f.path}…`);
      if ((await hashFile(file)) !== f.sha256) { log.warn(`repair: ${f.path} is damaged, removing`); fs.rmSync(file, { force: true }); }
    }
  }

  function progressReporter(emit, id, total, label) {
    let done = 0;
    const samples = [];
    return (delta) => {
      done += delta;
      const now = Date.now();
      samples.push([now, done]);
      while (samples.length > 1 && now - samples[0][0] > 5000) samples.shift();
      const speed = samples.length > 1 ? (done - samples[0][1]) / ((now - samples[0][0]) / 1000) : 0;
      emit({ type: "progress", id, fraction: total ? Math.max(0, Math.min(1, done / total)) : 1,
        detail: `${label}${amount(done, total)} of ${amount(total, total)}` + (speed > 0 ? ` · ${(speed / 1e6).toFixed(1)} MB/s` : "") });
    };
  }

  function downloadError(err, step, id, what) {
    const cancelled = err.message === "Cancelled";
    step(id, "error", cancelled ? "Cancelled" : "Download interrupted");
    return new SetupError(cancelled ? "Setup cancelled." : `${what} download failed: ${err.message}. Your progress is saved; choose Try again to resume.`,
      cancelled ? "cancelled" : "download_failed");
  }

  async function installEngine(m, emit, step, signal) {
    const total = m.engine.archives.reduce((n, a) => n + a.size, 0);
    step("engine", "active", `Downloading the image engine (${gb(total)})…`);
    fs.mkdirSync(paths.downloads, { recursive: true });
    const onBytes = progressReporter(emit, "engine", total, "");
    for (const a of m.engine.archives) {
      await downloadFile(a.url, path.join(paths.downloads, a.name), { size: a.size, sha256: a.sha256, signal, onBytes })
        .catch((err) => { throw downloadError(err, step, "engine", "Engine"); });
    }
    step("engine", "active", "Unpacking the image engine…");
    const fresh = paths.engine + ".new";
    fs.rmSync(fresh, { recursive: true, force: true });
    const files = [];
    try {
      for (const a of m.engine.archives) {
        files.push(...await extract(path.join(paths.downloads, a.name), fresh, { signal,
          onProgress: (done, all) => emit({ type: "progress", id: "engine", fraction: all ? done / all : 1, detail: `Unpacking ${a.name}… ${Math.round((done / (all || 1)) * 100)}%` }) }));
      }
      if (!fs.existsSync(path.join(fresh, m.engine.exe))) throw new Error(`${m.engine.exe} is not in the download`);
    } catch (err) {
      fs.rmSync(fresh, { recursive: true, force: true });
      if (signal?.aborted) { step("engine", "error", "Cancelled"); throw new SetupError("Setup cancelled.", "cancelled"); }
      // A damaged archive is deleted so the next attempt downloads it again.
      for (const a of m.engine.archives) fs.rmSync(path.join(paths.downloads, a.name), { force: true });
      step("engine", "error", "Unpacking failed");
      throw new SetupError(`The engine download could not be unpacked (${err.message}). Choose Try again to download it again.`, "engine_invalid");
    }
    const old = paths.engine + ".old";
    fs.rmSync(old, { recursive: true, force: true });
    if (fs.existsSync(paths.engine)) fs.renameSync(paths.engine, old);
    fs.renameSync(fresh, paths.engine);
    fs.rmSync(old, { recursive: true, force: true });
    store.write(paths.engineMarker, { release: m.engine.release, commit: m.engine.commit, files, installedAt: new Date().toISOString() });
    for (const a of m.engine.archives) fs.rmSync(path.join(paths.downloads, a.name), { force: true });
    step("engine", "done", "Installed");
  }

  async function run({ emit, signal, repair = false }) {
    if (running) throw new SetupError("Setup is already running.");
    if (videoRunning || extraRunning) throw new SetupError("Wait for the other download to finish.", "busy");
    running = true;
    const step = (id, status, detail = "") => emit({ type: "step", id, status, detail });
    try {
      const m = manifest();
      if (!m) throw new SetupError("The engine manifest is missing. Download OwnGen again.", "manifest_missing");

      // 1. hardware
      step("hardware", "active", "Checking your graphics card…");
      const hw = await hardware.probe();
      if (!hw.ok) { step("hardware", "error", "Not supported"); throw new SetupError(hw.detail, hw.status); }
      const tier = hw.limits.tier;
      const missing = (hardware.missingRuntime || (() => []))();
      if (missing.length) {
        log.warn(`setup: Visual C++ runtime files missing: ${missing.join(", ")}`);
        step("hardware", "error", "A Windows component is missing");
        throw new SetupError("OwnGen needs the free Microsoft Visual C++ Redistributable (x64), which is not installed on this PC. Download it from Microsoft, install it, then choose Try again.", "vc_redist_missing");
      }
      step("hardware", "done", `${hw.detail} · ${hw.limits.tierLabel} model pack`);
      emit({ type: "tier", tier, downloadBytes: state(tier).downloadBytes });

      if (repair) await prepareRepair(tier, step);

      // 2. disk
      step("disk", "active", "Checking free disk space…");
      const needEngine = !engineReady();
      const todo = missingModelFiles(tier);
      const need = (needEngine ? m.engine.archives.reduce((n, a) => n + a.size, 0) + (m.engine.installedBytes || 0) : 0)
        + todo.reduce((n, f) => n + f.size, 0) + HEADROOM;
      const free = hardware.freeBytes(paths.root);
      if (free !== null && free < need) {
        step("disk", "error", "Not enough space");
        throw new SetupError(`OwnGen needs about ${gb(need)} of free space on this drive but only ${gb(free)} is available. Free up space, or move the OwnGen folder to another drive.`, "disk_space");
      }
      step("disk", "done", free === null ? "OK" : `${(free / GB).toFixed(0)} GB free`);

      // 3. engine
      if (!needEngine) step("engine", "done", paths.serverOverride ? "Using a local engine (development)" : "Already installed");
      else await installEngine(m, emit, step, signal);

      // 4. model files
      if (!todo.length) {
        step("model", "done", "Already installed");
      } else {
        const total = todo.reduce((n, f) => n + f.size, 0);
        step("model", "active", `Downloading the image model (${gb(total)})…`);
        fs.mkdirSync(paths.models, { recursive: true });
        const onBytes = progressReporter(emit, "model", total, "");
        for (const f of todo) {
          await downloadFile(f.url, filePath(f), { size: f.size, sha256: f.sha256, signal, onBytes })
            .catch((err) => { throw downloadError(err, step, "model", "Model"); });
        }
        step("model", "done", "Installed");
      }
      store.write(paths.modelsMarker, { tier, files: tierFiles(tier).map((f) => f.path), installedAt: new Date().toISOString() });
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

  return { state, run, isRunning: () => running, missingModelFiles, tierFiles, engineArgs, tierInfo, safetyModel, safetyThreshold,
    videoFiles, videoState, videoArgs, videoRecipe, installVideo, isVideoRunning: () => videoRunning,
    upscaleInfo, styleList, installExtra, isExtraRunning: () => !!extraRunning };
}

module.exports = { create, SetupError };
