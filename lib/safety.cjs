// Adult-content check for finished images, using AdamCodd/vit-base-nsfw-detector (Apache-2.0,
// quantized ONNX, about 88 MB) on the CPU with onnxruntime-node. Images it flags are not saved.
// The check fails closed: if the checker cannot run, no image is shown or saved.
const png = require("./png.cjs");

const SIZE = 384;

class SafetyError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Resizes 8-bit RGB to size x size like PIL's BILINEAR filter (a triangle filter that widens when
// shrinking, so large images are averaged rather than aliased), then normalizes to [-1, 1] in CHW order.
function resample(src, w, h, size) {
  const pass = (input, inW, inH, outW, horizontal) => {
    const outLen = horizontal ? outW * inH * 3 : inW * outW * 3;
    const out = new Float32Array(outLen);
    const inLen = horizontal ? inW : inH;
    const scale = inLen / outW;
    const support = Math.max(scale, 1);
    for (let o = 0; o < outW; o++) {
      const center = (o + 0.5) * scale;
      const lo = Math.max(0, Math.floor(center - support)), hi = Math.min(inLen, Math.ceil(center + support));
      const weights = [];
      let sum = 0;
      for (let i = lo; i < hi; i++) { const wgt = Math.max(0, 1 - Math.abs((i + 0.5 - center) / support)); weights.push(wgt); sum += wgt; }
      for (let k = 0; k < weights.length; k++) weights[k] /= sum || 1;
      const lines = horizontal ? inH : inW;
      for (let l = 0; l < lines; l++) {
        let r = 0, g = 0, b = 0;
        for (let k = 0; k < weights.length; k++) {
          const i = lo + k;
          const idx = horizontal ? (l * inW + i) * 3 : (i * inW + l) * 3;
          r += input[idx] * weights[k]; g += input[idx + 1] * weights[k]; b += input[idx + 2] * weights[k];
        }
        const oi = horizontal ? (l * outW + o) * 3 : (o * inW + l) * 3;
        out[oi] = r; out[oi + 1] = g; out[oi + 2] = b;
      }
    }
    return out;
  };
  const tmp = pass(src, w, h, size, true);        // size x h
  return pass(tmp, size, h, size, false);         // size x size
}

function preprocess(pngBuf) {
  const { width, height, rgb } = png.decode(pngBuf);
  const hwc = resample(rgb, width, height, SIZE);
  const plane = SIZE * SIZE;
  const chw = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) {
      const v = Math.min(255, Math.max(0, Math.round(hwc[i * 3 + c])));   // PIL rounds to 8-bit
      chw[c * plane + i] = (v / 255 - 0.5) / 0.5;
    }
  }
  return chw;
}

function softmax(a) {
  const m = Math.max(...a);
  const e = a.map((x) => Math.exp(x - m));
  const s = e.reduce((x, y) => x + y, 0);
  return e.map((x) => x / s);
}

function create({ modelPath, threshold = 0.8, log, loadOrt = () => require("onnxruntime-node") }) {
  let session = null;
  let ort = null;
  async function load() {
    if (session) return session;
    try {
      ort = loadOrt();
      session = await ort.InferenceSession.create(modelPath, { executionProviders: ["cpu"], intraOpNumThreads: 2, graphOptimizationLevel: "all" });
      log?.info(`safety: model loaded (threshold ${threshold})`);
      return session;
    } catch (err) {
      log?.error(`safety: could not load the checker: ${err.stack || err}`);
      throw new SafetyError("safety_unavailable", "The content filter could not start, so the image was not shown. Choose Repair setup. If this keeps happening, copy diagnostics and send them to support.");
    }
  }
  return {
    async check(pngBuf) {
      const s = await load();
      const t0 = Date.now();
      let logits;
      try {
        const input = new ort.Tensor("float32", preprocess(pngBuf), [1, 3, SIZE, SIZE]);
        const out = await s.run({ [s.inputNames[0]]: input });
        logits = Array.from(out[s.outputNames[0]].data);
      } catch (err) {
        log?.error(`safety: check failed: ${err.stack || err}`);
        throw new SafetyError("safety_unavailable", "The content filter could not check this image, so it was not shown. Try again.");
      }
      const score = softmax(logits)[1];   // labels: 0 = sfw, 1 = nsfw
      log?.info(`safety: score ${score.toFixed(3)} in ${Date.now() - t0} ms`);
      return { score, flagged: score >= threshold };
    },
    warm() { return load().then(() => true, () => false); },
  };
}

// Used with OWNGEN_FAKE_ENGINE: flags prompts that contain "__filtered__", and starting pictures when
// OWNGEN_TEST_FLAG_SOURCE=1 (a starting picture is checked with an empty prompt and `source: true`).
function createFake() {
  return { async check(_png, { prompt = "", source = false } = {}) {
    const f = /__filtered__/.test(prompt) || (source && process.env.OWNGEN_TEST_FLAG_SOURCE === "1");
    return { score: f ? 0.99 : 0.01, flagged: f };
  }, warm: async () => true };
}

module.exports = { create, createFake, preprocess, resample, softmax, SafetyError, SIZE };
