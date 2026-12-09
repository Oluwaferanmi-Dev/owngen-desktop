// NVIDIA GPU detection through nvidia-smi (works before any Python libraries exist).
const { execFile } = require("node:child_process");
const os = require("node:os");
const fs = require("node:fs");
const { limitsFor, videoLimitsFor } = require("./params.cjs");

const MIN_VRAM_MB = 3800;      // a "4 GB" card reports about 4096 MiB (some 4032)
const MIN_DRIVER = 452.39;     // minimum Windows driver for the CUDA 11.8 build we ship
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
function assess(gpus, ramBytes) {
  const ram = ramBytes ?? os.totalmem();
  if (!gpus.length) {
    return { status: "no_gpu", ok: false, title: "No NVIDIA GPU found",
      detail: "OwnGen needs an NVIDIA graphics card with up-to-date drivers. If you have one, install the latest driver from nvidia.com and restart your PC.",
      gpu: null, warnings: [], limits: limitsFor(0), videoLimits: videoLimitsFor(0) };
  }
  const gpu = [...gpus].sort((a, b) => b.vramMb - a.vramMb)[0];
  const warnings = [];
  const base = { gpu, limits: limitsFor(gpu.vramMb), videoLimits: videoLimitsFor(gpu.vramMb), warnings };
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
  if (gpu.vramMb < 6000) warnings.push("Low-memory mode: sizes are limited and generation is slower.");
  return { ...base, status: "ok", ok: true, title: "Your GPU is supported", detail: `${gpu.name} · ${(gpu.vramMb / 1024).toFixed(1)} GB` };
}

async function probe() {
  if (process.env.OWNGEN_TEST === "1" && process.env.OWNGEN_TEST_GPUS) {
    return assess(JSON.parse(process.env.OWNGEN_TEST_GPUS), 16 * 1024 ** 3);
  }
  const { gpus } = await query();
  return assess(gpus);
}

function freeBytes(dir) {
  try {
    const s = fs.statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return null;
  }
}

module.exports = { probe, parse, assess, freeBytes, MIN_VRAM_MB, MIN_DRIVER };
