const test = require("node:test");
const assert = require("node:assert/strict");
const hw = require("../lib/hardware.cjs");

const GB = 1024 ** 3;
const gpu = (o) => ({ name: "NVIDIA GeForce GTX 1650", vramMb: 4096, driver: "610.91", capability: 7.5, ...o });

test("parses nvidia-smi csv, with and without compute capability", () => {
  assert.deepEqual(hw.parse("NVIDIA GeForce GTX 1650, 4096, 610.91, 7.5\n"), [gpu({})]);
  assert.equal(hw.parse("NVIDIA GeForce GTX 1080, 8192, 551.23\r\n")[0].capability, null);
  assert.deepEqual(hw.parse("\n garbage \n"), []);
});
test("no GPU", () => assert.equal(hw.assess([], 16 * GB).status, "no_gpu"));
test("4 GB card is accepted, in low-memory mode", () => {
  const r = hw.assess([gpu({})], 16 * GB);
  assert.equal(r.ok, true);
  assert.equal(r.limits.tier, "low");
  assert.ok(r.warnings.some((w) => /Low-memory/.test(w)));
});
test("a 4 GB card reporting 4032 MiB is still accepted", () => assert.ok(hw.assess([gpu({ vramMb: 4032 })], 16 * GB).ok));
test("2 GB card is rejected", () => assert.equal(hw.assess([gpu({ vramMb: 2048 })], 16 * GB).status, "low_vram"));
test("drivers older than CUDA 12 are rejected; older 12.x drivers only warn", () => {
  assert.equal(hw.assess([gpu({ driver: "472.12" })], 16 * GB).status, "old_driver");
  const r = hw.assess([gpu({ driver: "531.79" })], 16 * GB);
  assert.equal(r.ok, true);
  assert.ok(r.warnings.some((w) => /older than recommended/.test(w)));
  assert.equal(hw.assess([gpu({ driver: "610.91" })], 16 * GB).warnings.some((w) => /driver/.test(w)), false);
});
test("pre-Maxwell GPU is rejected", () => assert.equal(hw.assess([gpu({ capability: 3.5 })], 16 * GB).status, "unsupported_gpu"));
test("picks the GPU with the most VRAM", () => {
  const r = hw.assess([gpu({ name: "small", vramMb: 2048 }), gpu({ name: "big", vramMb: 8192 })], 16 * GB);
  assert.equal(r.gpu.name, "big");
  assert.equal(r.limits.tier, "standard");
});
test("tier and sizes come with the assessment", () => {
  const r = hw.assess([gpu({ vramMb: 6144 })], 16 * GB);
  assert.equal(r.limits.tier, "medium");
  assert.equal(r.limits.tierLabel, "Standard");
  assert.equal(r.limits.defaultSize, "square");
  assert.equal(r.ramBytes, 16 * GB);
});
test("low RAM warns but does not block", () => {
  const r = hw.assess([gpu({})], 4 * GB);
  assert.ok(r.ok);
  assert.ok(r.warnings.some((w) => /8 GB of RAM/.test(w)));
});
test("the Visual C++ runtime check only applies on Windows", () => {
  const missing = hw.missingRuntime({ SystemRoot: "/nonexistent" });
  if (process.platform === "win32") assert.deepEqual(missing, hw.VC_RUNTIME_DLLS);
  else assert.deepEqual(missing, []);
  assert.deepEqual(hw.missingRuntime({ OWNGEN_TEST: "1", OWNGEN_TEST_MISSING_RUNTIME: "vcomp140.dll" }), ["vcomp140.dll"]);
});

test("pack override: app names and ids are accepted, anything else is ignored", () => {
  const f = (v) => hw.packOverride(null, { OWNGEN_PACK: v });
  assert.equal(f("Lite"), "low");
  assert.equal(f(" standard \n"), "medium");   // the app calls the second pack "Standard"
  assert.equal(f("plus"), "standard");
  assert.equal(f("MAX"), "high");
  assert.equal(f("high"), "high");
  assert.equal(f("huge"), null);
  assert.equal(f(""), null);
  assert.equal(hw.packOverride(null, {}), null);
});
test("pack override is read from owngen-pack.txt next to the app", () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owngen-pack-"));
  try {
    assert.equal(hw.packOverride(dir, {}), null);
    fs.writeFileSync(path.join(dir, "owngen-pack.txt"), "Standard\r\n");
    assert.equal(hw.packOverride(dir, {}), "medium");
    assert.equal(hw.packOverride(dir, { OWNGEN_PACK: "max" }), "high");   // the variable wins
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test("a forced pack changes the pack and adds a warning, but sizes still follow the real GPU", () => {
  const auto = hw.assess([gpu({})], 16 * GB);
  const forced = hw.assess([gpu({})], 16 * GB, { pack: "medium" });
  assert.equal(auto.limits.forced, false);
  assert.equal(forced.limits.tier, "medium");
  assert.equal(forced.limits.forced, true);
  assert.deepEqual(forced.limits.sizes, auto.limits.sizes);   // still the small sizes on a 4 GB card
  assert.ok(forced.warnings.some((w) => /chosen by hand/.test(w)));
  assert.equal(hw.assess([gpu({})], 16 * GB, { pack: "bogus" }).limits.tier, "low");
});

test("video: offered on 6 GB cards and up, explained on 4 GB cards", () => {
  assert.equal(hw.assess([gpu({ vramMb: 8192 })], 16 * GB).video.ok, true);
  const small = hw.assess([gpu({ vramMb: 4096 })], 16 * GB);
  assert.equal(small.ok, true, "images still work");
  assert.equal(small.video.ok, false);
  assert.match(small.video.reason, /6 GB/);
  assert.equal(hw.assess([], 16 * GB).video.ok, false);
});
test("video test switch: OWNGEN_VIDEO or owngen-video.txt allow video on a 4 GB card, with a warning", () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  assert.equal(hw.videoOverride(null, { OWNGEN_VIDEO: "1" }), true);
  assert.equal(hw.videoOverride(null, { OWNGEN_VIDEO: "on" }), true);
  assert.equal(hw.videoOverride(null, { OWNGEN_VIDEO: "0" }), false);
  assert.equal(hw.videoOverride(null, {}), false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-v-"));
  assert.equal(hw.videoOverride(dir, {}), false);
  fs.writeFileSync(path.join(dir, "owngen-video.txt"), "");
  assert.equal(hw.videoOverride(dir, {}), true);
  const r = hw.assess([gpu({ vramMb: 4096 })], 16 * GB, { video: true });
  assert.equal(r.video.ok, true);
  assert.equal(r.video.forced, true);
  assert.ok(r.warnings.some((w) => /Test mode: video/.test(w)));
});
