#!/usr/bin/env node
// A stand-in for stable-diffusion.cpp's sd-cli in upscale mode, for tests without a GPU:
//   sd-cli -M upscale --upscale-model <file> --upscale-repeats 1 --upscale-tile-size 128 -i <in.png> -o <out.png>
// It enlarges the picture four times (nearest neighbour) and draws a progress bar per tile like the real tool.
// OWNGEN_FAKE_UPSCALE=oom|crash makes it fail; OWNGEN_FAKE_STEP_DELAY (seconds per tile, default 0.01) slows it down.
const fs = require("node:fs");
const png = require("../../lib/png.cjs");

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const delay = Number(process.env.OWNGEN_FAKE_STEP_DELAY || "0.01") * 1000;

(async () => {
  if (opt("-M") !== "upscale") { console.log("[E] this stand-in only does -M upscale"); process.exit(2); }
  const model = opt("--upscale-model"), input = opt("-i"), output = opt("-o");
  if (!model || !fs.existsSync(model)) { console.log(`[E] load upscale model from '${model}' failed`); process.exit(1); }
  if (!input || !fs.existsSync(input)) { console.log(`[E] load image from '${input}' failed`); process.exit(1); }
  const { width, height, rgb } = png.decode(fs.readFileSync(input));
  const tile = Number(opt("--upscale-tile-size") || 128);
  const tiles = Math.ceil(width / tile) * Math.ceil(height / tile);
  console.log(`[I] upscaling from (${width} x ${height}) to (${width * 4} x ${height * 4})`);
  for (let t = 1; t <= tiles; t++) {
    await sleep(delay);
    process.stdout.write(`  |${"=".repeat(Math.round((50 * t) / tiles))}${" ".repeat(50 - Math.round((50 * t) / tiles))}| ${t}/${tiles} - 0.1s/it\r`);
    if (process.env.OWNGEN_FAKE_UPSCALE === "oom" && t === 1) { console.log("\n[E] ggml_backend_cuda_buffer_type_alloc_buffer: cudaMalloc failed: out of memory"); process.exit(1); }
    if (process.env.OWNGEN_FAKE_UPSCALE === "crash" && t === 1) { console.log("\n[E] fatal error"); process.exit(3); }
  }
  const W = width * 4, H = height * 4;
  const out = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const s = (Math.floor(y / 4) * width + Math.floor(x / 4)) * 3, d = (y * W + x) * 3;
    out[d] = rgb[s]; out[d + 1] = rgb[s + 1]; out[d + 2] = rgb[s + 2];
  }
  fs.writeFileSync(output, png.encode(W, H, out));
  console.log("\n[I] upscale completed in 1.00 s --- executor.cpp:249");
})();
