const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const safety = require("../lib/safety.cjs");
const png = require("../lib/png.cjs");

const solid = (w, h, [r, g, b]) => { const px = Buffer.alloc(w * h * 3); for (let i = 0; i < px.length; i += 3) { px[i] = r; px[i + 1] = g; px[i + 2] = b; } return png.encode(w, h, px); };
const log = { info() {}, error() {} };

// A stand-in for onnxruntime-node that returns fixed logits and records its input.
function fakeOrt(logits, { failLoad = false, failRun = false } = {}) {
  const seen = {};
  return {
    seen,
    Tensor: class { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } },
    InferenceSession: { async create(model, opts) {
      if (failLoad) throw new Error("cannot load");
      seen.model = model; seen.opts = opts;
      return { inputNames: ["pixel_values"], outputNames: ["logits"], async run(feeds) {
        if (failRun) throw new Error("bad input");
        seen.input = feeds.pixel_values;
        return { logits: { data: Float32Array.from(logits) } };
      } };
    } },
  };
}

test("preprocessing gives a 3x384x384 tensor in [-1, 1], channels in RGB order", () => {
  const x = safety.preprocess(solid(1024, 768, [255, 0, 128]));
  const plane = 384 * 384;
  assert.equal(x.length, 3 * plane);
  assert.equal(x[0], 1);
  assert.equal(x[plane], -1);
  assert.ok(Math.abs(x[2 * plane] - (128 / 255 - 0.5) / 0.5) < 1e-6);
  assert.ok(x.every((v) => v >= -1 && v <= 1));
});
test("resizing averages instead of skipping pixels when shrinking", () => {
  // 2x1 checkerboard columns (black/white) shrunk by 2 should come out mid-grey.
  const w = 768, h = 768, px = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.fill(x % 2 ? 255 : 0, (y * w + x) * 3, (y * w + x) * 3 + 3);
  const out = safety.resample(px, w, h, 384);
  for (let i = 0; i < 50; i++) assert.ok(Math.abs(out[i * 3 * 97] - 127.5) < 40, `pixel ${i} is ${out[i * 3 * 97]}`);
});
test("flags images at or above the threshold", async () => {
  const sfw = fakeOrt([3, -3]), nsfw = fakeOrt([-2, 2]);
  const a = await safety.create({ modelPath: "m.onnx", threshold: 0.8, log, loadOrt: () => sfw }).check(solid(64, 64, [1, 2, 3]));
  assert.equal(a.flagged, false);
  assert.ok(a.score < 0.01);
  const b = await safety.create({ modelPath: "m.onnx", threshold: 0.8, log, loadOrt: () => nsfw }).check(solid(64, 64, [1, 2, 3]));
  assert.equal(b.flagged, true);
  assert.ok(b.score > 0.98);
  assert.deepEqual(sfw.seen.input.dims, [1, 3, 384, 384]);
  assert.equal(sfw.seen.model, "m.onnx");
  assert.deepEqual(sfw.seen.opts.executionProviders, ["cpu"]);
});
test("fails closed: if the checker cannot load or run, no image gets through", async () => {
  const s1 = safety.create({ modelPath: "m.onnx", log, loadOrt: () => fakeOrt([0, 0], { failLoad: true }) });
  await assert.rejects(s1.check(solid(8, 8, [0, 0, 0])), (e) => e.code === "safety_unavailable");
  assert.equal(await s1.warm(), false);
  const s2 = safety.create({ modelPath: "m.onnx", log, loadOrt: () => fakeOrt([0, 0], { failRun: true }) });
  await assert.rejects(s2.check(solid(8, 8, [0, 0, 0])), (e) => e.code === "safety_unavailable");
  const s3 = safety.create({ modelPath: "m.onnx", log, loadOrt: () => { throw new Error("no native module"); } });
  await assert.rejects(s3.check(solid(8, 8, [0, 0, 0])), (e) => e.code === "safety_unavailable");
});
test("the fake checker used in UI tests only flags the test keyword", async () => {
  const f = safety.createFake();
  assert.equal((await f.check(null, { prompt: "a cat" })).flagged, false);
  assert.equal((await f.check(null, { prompt: "__filtered__ a cat" })).flagged, true);
});
// Runs the real model when it is available: OWNGEN_SAFETY_MODEL=/path/to/model_quantized.onnx
test("real model: a plain test image scores as safe", { skip: !process.env.OWNGEN_SAFETY_MODEL && "set OWNGEN_SAFETY_MODEL to run" }, async () => {
  assert.ok(fs.existsSync(process.env.OWNGEN_SAFETY_MODEL));
  const s = safety.create({ modelPath: process.env.OWNGEN_SAFETY_MODEL, log });
  const r = await s.check(solid(512, 512, [40, 120, 200]));
  assert.equal(r.flagged, false);
});
