// NVIDIA GPU detection through nvidia-smi (ships with the NVIDIA driver, so it works before setup).
const { execFile } = require("node:child_process");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const { limitsFor, videoFor } = require("./params.cjs");

const MIN_VRAM_MB = 3800;      // a "4 GB" card reports about 4096 MiB (some 4032)
const MIN_DRIVER = 527.41;     // first Windows driver for CUDA 12 (the engine build uses the CUDA 12 runtime)
const GOOD_DRIVER = 570;       // CUDA 12.8 driver; older 12.x drivers should work but are untested
const MIN_RAM_BYTES = 7.5 * 1024 ** 3;
const MIN_CAPABILITY = 5.0;    // Maxwell (GTX 900 series) and newer

function smiCandidates() {
  if (process.platform !== "win32") return ["nvidia-smi"];
  const sys = process.env.SystemRoot || "C:\\Windows";
  return [
    "nvidia-smi",
    `${sys}\\System32\\nvidia-smi.exe`,
    "C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe",
  ];
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 15000, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

function parse(csv) {
  const gpus = [];
  for (const line of csv.split(/\r?\n/)) {
    const parts = line.split(",").map((s) => s.trim());
    if (parts.length < 3 || !parts[0]) continue;
    const vramMb = Number.parseInt(parts[1], 10);
    if (!Number.isFinite(vramMb)) continue;
    const capability = parts[3] ? Number.parseFloat(parts[3]) : null;
    gpus.push({ name: parts[0], vramMb, driver: parts[2], capability: Number.isFinite(capability) ? capability : null });
  }
  return gpus;
}

async function query() {
  for (const cmd of smiCandidates()) {
    for (const fields of ["name,memory.total,driver_version,compute_cap", "name,memory.total,driver_version"]) {
      try {
        const out = await run(cmd, [`--query-gpu=${fields}`, "--format=csv,noheader,nounits"]);
        const gpus = parse(out);
        if (gpus.length) return { gpus };
      } catch {}
    }
  }
  return { gpus: [] };
}

// Pure decision logic so it can be unit tested.
function assess(gpus, ramBytes, opts = {}) {
  const ram = ramBytes ?? os.totalmem();
  if (!gpus.length) {
    return { status: "no_gpu", ok: false, title: "No NVIDIA GPU found",
      detail: "OwnGen needs an NVIDIA graphics card with up-to-date drivers. If you have one, install the latest driver from nvidia.com and restart your PC.",
      gpu: null, warnings: [], limits: limitsFor(0, ram), video: videoFor(0, ram), ramBytes: ram };
  }
  const gpu = [...gpus].sort((a, b) => b.vramMb - a.vramMb)[0];
  const warnings = [];
  const base = { gpu, limits: limitsFor(gpu.vramMb, ram, opts.pack), video: videoFor(gpu.vramMb, ram, opts.video), ramBytes: ram, warnings };
  if (gpu.capability !== null && gpu.capability < MIN_CAPABILITY) {
    return { ...base, status: "unsupported_gpu", ok: false, title: "This GPU is too old",
      detail: `${gpu.name} is not supported. OwnGen needs a GeForce GTX 900 series card or newer.` };
  }
  if (gpu.vramMb < MIN_VRAM_MB) {
    return { ...base, status: "low_vram", ok: false, title: "Not enough GPU memory",
      detail: `${gpu.name} has ${(gpu.vramMb / 1024).toFixed(1)} GB of video memory. OwnGen needs at least 4 GB.` };
  }
  if (Number.parseFloat(gpu.driver) < MIN_DRIVER) {
    return { ...base, status: "old_driver", ok: false, title: "Update your NVIDIA driver",
      detail: `Driver ${gpu.driver} is too old. Install version ${MIN_DRIVER} or newer from nvidia.com, then restart OwnGen.` };
  }
  if (ram < MIN_RAM_BYTES) warnings.push("Your PC has less than 8 GB of RAM. Generation may be slow or fail.");
  if (Number.parseFloat(gpu.driver) < GOOD_DRIVER) warnings.push(`Your NVIDIA driver (${gpu.driver}) is older than recommended. If images fail to generate, install the latest driver from nvidia.com.`);
  if (base.limits.forced) warnings.push(`Test mode: the ${base.limits.tierLabel} model pack was chosen by hand instead of by your GPU.`);
  if (base.video.forced) warnings.push("Test mode: video is switched on by hand (owngen-video.txt) although this PC is below the video minimum.");
  if (gpu.vramMb < 5800) warnings.push("Low-memory mode: OwnGen uses smaller image sizes on this GPU, and images take longer.");
  return { ...base, status: "ok", ok: true, title: "Your GPU is supported", detail: `${gpu.name} · ${(gpu.vramMb / 1024).toFixed(1)} GB` };
}

// The engine (stable-diffusion.cpp) and the content filter (onnxruntime) are built with Visual C++
// and need its runtime DLLs, which come with the "Microsoft Visual C++ Redistributable (x64)".
const VC_RUNTIME_DLLS = ["vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll", "msvcp140_1.dll",
  "msvcp140_atomic_wait.dll", "msvcp140_codecvt_ids.dll", "vcomp140.dll"];
function missingRuntime(env = process.env) {
  if (env.OWNGEN_TEST === "1" && env.OWNGEN_TEST_MISSING_RUNTIME) return env.OWNGEN_TEST_MISSING_RUNTIME.split(",");
  if (process.platform !== "win32") return [];
  const sys = path.join(env.SystemRoot || "C:\\Windows", "System32");
  return VC_RUNTIME_DLLS.filter((d) => !fs.existsSync(path.join(sys, d)));
}

// Testing switch: pick the model pack by hand (low | medium | standard | high). Read from the
// OWNGEN_PACK environment variable, or from a text file named owngen-pack.txt next to OwnGen.exe.
// Anything else is ignored. Delete the file to go back to the automatic choice.
function packOverride(root, env = process.env) {
  let v = env.OWNGEN_PACK;
  if (!v && root) { try { v = fs.readFileSync(path.join(root, "owngen-pack.txt"), "utf8"); } catch {} }
  v = String(v || "").trim().toLowerCase();
  const alias = { lite: "low", standard: "medium", plus: "standard", max: "high" };
  // "standard" is the name of the second pack in the app but the id of the third; the app's names win.
  const id = alias[v] || v;
  return ["low", "medium", "standard", "high"].includes(id) ? id : null;
}

// Testing switch: allow video on a PC below the minimum (for example a 4 GB card), to see whether it
// works. On when OWNGEN_VIDEO=1 or a file named owngen-video.txt sits next to OwnGen.exe.
function videoOverride(root, env = process.env) {
  if (["1", "on", "yes", "true"].includes(String(env.OWNGEN_VIDEO || "").trim().toLowerCase())) return true;
  return !!root && fs.existsSync(path.join(root, "owngen-video.txt"));
}

async function probe(opts = {}) {
  if (process.env.OWNGEN_TEST === "1" && process.env.OWNGEN_TEST_GPUS) {
    return assess(JSON.parse(process.env.OWNGEN_TEST_GPUS), Number(process.env.OWNGEN_TEST_RAM_GB || 16) * 1024 ** 3, opts);
  }
  const { gpus } = await query();
  return assess(gpus, undefined, opts);
}

// Video memory in use right now (all programs together), in MiB; null if it can't be read.
// Logged around each image so slow runs can be matched to other programs holding GPU memory.
async function vramUsed() {
  if (process.env.OWNGEN_TEST === "1") return process.env.OWNGEN_TEST_VRAM_USED ? Number(process.env.OWNGEN_TEST_VRAM_USED) : null;
  for (const cmd of smiCandidates()) {
    try {
      const out = await run(cmd, ["--query-gpu=memory.used", "--format=csv,noheader,nounits"]);
      const v = Number.parseInt(out.split(/\r?\n/)[0], 10);
      if (Number.isFinite(v)) return v;
    } catch {}
  }
  return null;
}

function freeBytes(dir) {
  try {
    const s = fs.statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return null;
  }
}

module.exports = { probe, parse, assess, packOverride, videoOverride, vramUsed, freeBytes, missingRuntime, VC_RUNTIME_DLLS, MIN_VRAM_MB, MIN_DRIVER, GOOD_DRIVER };
