const test = require("node:test");
const assert = require("node:assert/strict");
const p = require("../lib/params.cjs");

const GB = 1024 ** 3;
const low = p.limitsFor(4096, 16 * GB), mid = p.limitsFor(6144, 16 * GB), std = p.limitsFor(8192, 16 * GB), high = p.limitsFor(12288, 32 * GB);
const base = { ...p.DEFAULTS, prompt: "a red fox" };

test("builds an engine request with defaults", () => {
  const { engine, record } = p.build(base, std);
  assert.deepEqual(engine, { prompt: "a red fox", width: 1024, height: 1024, steps: 8, seed: null });
  assert.deepEqual(record, { prompt: "a red fox", quality: "balanced", size: "square", style: "none", steps: 8 });
});
test("style adds wording to the engine prompt but not to the record", () => {
  const { engine, record } = p.build({ ...base, style: "photo" }, std);
  assert.match(engine.prompt, /^a red fox, realistic photograph/);
  assert.equal(record.prompt, "a red fox");
});
test("there is no negative prompt or guidance in the request (the model does not use them)", () => {
  const { engine } = p.build({ ...base, negative: "ugly", guidance: 7 }, std);
  assert.equal("negative" in engine, false);
  assert.equal("guidance" in engine, false);
});
test("rejects empty and oversized prompts", () => {
  assert.throws(() => p.build({ ...base, prompt: "   " }, std), p.ParamError);
  assert.throws(() => p.build({ ...base, prompt: "x".repeat(1501) }, std), p.ParamError);
});
test("the Lite pack starts on Detailed; the other packs start on Balanced", () => {
  assert.equal(low.defaultQuality, "detailed");
  for (const l of [mid, std, high]) assert.equal(l.defaultQuality, "balanced");
  assert.equal(p.limitsFor(4096, 16 * GB, "standard").defaultQuality, "balanced", "follows the pack, not the card");
  assert.equal(p.limitsFor(12288, 32 * GB, "low").defaultQuality, "detailed");
  for (const l of [low, mid, std, high]) assert.ok(l.defaultQuality in p.QUALITY);
});
test("4 GB cards get the smaller sizes; bigger cards get the full sizes", () => {
  assert.deepEqual(low.sizes, ["square-s", "portrait-s", "wide-s"]);
  assert.equal(low.defaultSize, "square-s");
  assert.throws(() => p.build({ ...base, size: "square" }, low), /too large/);
  assert.equal(p.build({ ...base, size: "square-s" }, low).engine.width, 768);
  for (const l of [mid, std, high]) { assert.deepEqual(l.sizes, ["square", "portrait", "landscape", "wide"]); assert.throws(() => p.build({ ...base, size: "square-s" }, l), /too large/); }
  assert.equal(p.build({ ...base, size: "wide" }, std).engine.width, 1344);
});
test("every size is a multiple of 16 and at most about one megapixel", () => {
  for (const s of Object.values(p.SIZES)) {
    assert.equal(s.width % 16, 0); assert.equal(s.height % 16, 0);
    assert.ok(s.width * s.height <= 1024 * 1024);
  }
});
test("tiers follow GPU memory and are capped by system RAM", () => {
  assert.equal(p.tierFor(4096, 16 * GB), "low");
  assert.equal(p.tierFor(6144, 16 * GB), "medium");
  assert.equal(p.tierFor(8192, 16 * GB), "standard");
  assert.equal(p.tierFor(12288, 16 * GB), "high");
  assert.equal(p.tierFor(24576, 15.8 * GB), "high");
  assert.equal(p.tierFor(12288, 12 * GB), "standard", "12 GB GPU with 12 GB RAM");
  assert.equal(p.tierFor(8192, 8 * GB), "low", "8 GB RAM holds only the small pack");
  assert.equal(p.tierFor(6144, 10 * GB), "medium");
});
test("quality presets and step limits", () => {
  assert.deepEqual(Object.values(p.QUALITY).map((q) => q.steps), [5, 8, 12]);
  assert.throws(() => p.build({ ...base, steps: 0 }, std));
  assert.throws(() => p.build({ ...base, steps: 31 }, std));
  assert.throws(() => p.build({ ...base, steps: 2.5 }, std));
  assert.equal(p.build({ ...base, steps: 20, quality: "custom" }, std).record.quality, "custom");
});
test("validates the seed", () => {
  assert.throws(() => p.build({ ...base, seed: -1 }, std));
  assert.throws(() => p.build({ ...base, seed: 1.5 }, std));
  assert.throws(() => p.build({ ...base, seed: 4294967296 }, std));
  assert.equal(p.build({ ...base, seed: 42 }, std).engine.seed, 42);
  assert.equal(p.build({ ...base, seed: "" }, std).engine.seed, null);
});

test("forcing a pack never changes the sizes", () => {
  const forced = p.limitsFor(4096, 16 * GB, "high");
  assert.equal(forced.tier, "high");
  assert.equal(forced.forced, true);
  assert.deepEqual(forced.sizes, p.SMALL_SIZES);
  assert.equal(p.limitsFor(4096, 16 * GB, "nonsense").tier, "low");
  assert.equal(p.limitsFor(4096, 16 * GB).forced, false);
});
