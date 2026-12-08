const test = require("node:test");
const assert = require("node:assert/strict");
const hw = require("../lib/hardware.cjs");

const GB = 1024 ** 3;
const gpu = (o) => ({ name: "NVIDIA GeForce GTX 1650", vramMb: 4096, driver: "552.22", capability: 7.5, ...o });

test("parses nvidia-smi csv, with and without compute capability", () => {
  assert.deepEqual(hw.parse("NVIDIA GeForce GTX 1650, 4096, 552.22, 7.5\n"), [gpu({})]);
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
test("old driver is rejected", () => assert.equal(hw.assess([gpu({ driver: "441.20" })], 16 * GB).status, "old_driver"));
test("pre-Maxwell GPU is rejected", () => assert.equal(hw.assess([gpu({ capability: 3.5 })], 16 * GB).status, "unsupported_gpu"));
test("picks the GPU with the most VRAM", () => {
  const r = hw.assess([gpu({ name: "small", vramMb: 2048 }), gpu({ name: "big", vramMb: 8192 })], 16 * GB);
  assert.equal(r.gpu.name, "big");
  assert.equal(r.limits.tier, "standard");
});
test("low RAM warns but does not block", () => {
  const r = hw.assess([gpu({})], 4 * GB);
  assert.ok(r.ok);
  assert.ok(r.warnings.some((w) => /8 GB of RAM/.test(w)));
});
