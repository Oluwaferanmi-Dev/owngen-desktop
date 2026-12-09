const test = require("node:test");
const assert = require("node:assert/strict");
const p = require("../lib/params.cjs");

const low = p.limitsFor(4096), std = p.limitsFor(8192);
const base = { ...p.DEFAULTS, prompt: "a red fox" };

test("builds an engine request with defaults", () => {
  const { engine, record } = p.build(base, low);
  assert.equal(engine.prompt, "a red fox");
  assert.equal(engine.width, 512);
  assert.equal(engine.seed, null);
  assert.equal(record.prompt, "a red fox");
});
test("style adds wording to the engine prompt but not to the record", () => {
  const { engine, record } = p.build({ ...base, style: "photo" }, low);
  assert.match(engine.prompt, /^a red fox, photograph/);
  assert.match(engine.negative, /illustration/);
  assert.equal(record.prompt, "a red fox");
});
test("rejects empty and oversized prompts", () => {
  assert.throws(() => p.build({ ...base, prompt: "   " }, low), p.ParamError);
  assert.throws(() => p.build({ ...base, prompt: "x".repeat(1501) }, low), p.ParamError);
});
test("size limits follow VRAM tier", () => {
  assert.throws(() => p.build({ ...base, size: "large" }, low), /too large/);
  assert.equal(p.build({ ...base, size: "large" }, std).engine.width, 768);
  assert.equal(p.build({ ...base, size: "portrait" }, low).engine.height, 640);
  assert.throws(() => p.build({ ...base, size: "wide" }, low), /too large/);
});
test("validates steps, guidance and seed", () => {
  assert.throws(() => p.build({ ...base, steps: 0 }, low));
  assert.throws(() => p.build({ ...base, steps: 61 }, low));
  assert.throws(() => p.build({ ...base, steps: 2.5 }, low));
  assert.throws(() => p.build({ ...base, guidance: 25 }, low));
  assert.throws(() => p.build({ ...base, seed: -1 }, low));
  assert.throws(() => p.build({ ...base, seed: 1.5 }, low));
  assert.equal(p.build({ ...base, seed: 42 }, low).engine.seed, 42);
  assert.equal(p.build({ ...base, seed: "" }, low).engine.seed, null);
});
test("every preset size fits the largest tier and the smallest tier has at least square", () => {
  for (const s of Object.values(p.SIZES)) assert.ok(p.sizeAllowed(s, std));
  assert.ok(p.sizeAllowed(p.SIZES.square, low));
});

test("video: tiers limit sizes; steps come from the video preset", () => {
  const vlow = p.videoLimitsFor(4096), vstd = p.videoLimitsFor(8192);
  const v = { ...p.DEFAULTS, prompt: "waves", style: "cinematic", videoQuality: "quick", videoSize: "landscape", loop: true };
  const { engine, record } = p.buildVideo(v, vlow);
  assert.equal(engine.steps, 12); assert.equal(engine.width, 512); assert.equal(engine.loop, true);
  assert.match(engine.prompt, /^waves, cinematic/);
  assert.equal(record.kind, "video"); assert.equal(record.prompt, "waves");
  assert.throws(() => p.buildVideo({ ...v, videoSize: "square" }, vlow), /too large/);
  assert.equal(p.buildVideo({ ...v, videoSize: "wide" }, vstd).engine.width, 640);
  assert.throws(() => p.buildVideo({ ...v, videoQuality: "x" }, vstd));
  assert.throws(() => p.buildVideo({ ...v, prompt: "" }, vstd));
  for (const s of Object.values(p.VIDEO_SIZES)) assert.ok(p.sizeAllowed(s, vstd));
  assert.ok(p.sizeAllowed(p.VIDEO_SIZES.small, vlow));
});
