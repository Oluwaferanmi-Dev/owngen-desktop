const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Upscaler, UpscaleError, cliPath } = require("../lib/upscale.cjs");
const png = require("../lib/png.cjs");

const CLI = path.join(__dirname, "fixtures", "fake-sd-cli.cjs");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "og-u-"));
function mk({ env = {}, exe = process.execPath, prefixArgs = [CLI] } = {}) {
  const dir = tmp();
  const model = path.join(dir, "esrgan.pth"); fs.writeFileSync(model, "x");
  return { dir, model, up: new Upscaler({ exe, prefixArgs, cwd: dir, env, tmpDir: path.join(dir, "tmp"), tile: 128 }) };
}
const picture = (w, h) => { const rgb = Buffer.alloc(w * h * 3); for (let i = 0; i < rgb.length; i++) rgb[i] = (i * 7) & 255; return png.encode(w, h, rgb); };

test("enlarges a picture four times and reports progress by part", async () => {
  const { up, model, dir } = mk();
  const seen = [];
  const r = await up.run(picture(300, 200), { model, onProgress: (p) => seen.push(p) });
  const out = png.decode(r.png);
  assert.deepEqual([out.width, out.height], [1200, 800]);
  assert.equal(out.rgb[0], png.decode(picture(300, 200)).rgb[0], "pixels come from the source");
  assert.ok(seen.length >= 1 && seen.at(-1).step === seen.at(-1).total && seen[0].total === 6, JSON.stringify(seen));
  assert.deepEqual(fs.readdirSync(path.join(dir, "tmp")), [], "temporary files are removed");
  assert.equal(up.busy, false);
});
test("a missing model or engine tool gives a plain error", async () => {
  const { up, dir } = mk();
  await assert.rejects(() => up.run(picture(64, 64), { model: path.join(dir, "nope.pth") }), (e) => e.code === "upscale_failed");
  const gone = mk({ exe: path.join(tmp(), "sd-cli.exe"), prefixArgs: [] });
  await assert.rejects(() => gone.up.run(picture(64, 64), { model: gone.model }), (e) => e.code === "engine_missing" && /Repair setup/.test(e.message));
});
test("out of memory and crashes are explained", async () => {
  const oom = mk({ env: { OWNGEN_FAKE_UPSCALE: "oom" } });
  await assert.rejects(() => oom.up.run(picture(64, 64), { model: oom.model }), (e) => e.code === "out_of_memory" && /GPU ran out of memory/.test(e.message));
  const crash = mk({ env: { OWNGEN_FAKE_UPSCALE: "crash" } });
  await assert.rejects(() => crash.up.run(picture(64, 64), { model: crash.model }), (e) => e.code === "upscale_failed");
});
test("cancel stops it; only one picture at a time", async () => {
  const { up, model } = mk({ env: { OWNGEN_FAKE_STEP_DELAY: "0.3" } });
  const first = up.run(picture(512, 512), { model });
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(up.busy, true);
  await assert.rejects(() => up.run(picture(64, 64), { model }), (e) => e.code === "busy");
  up.cancel();
  await assert.rejects(first, (e) => e instanceof UpscaleError && e.code === "cancelled");
  assert.equal(up.busy, false);
  const again = await up.run(picture(64, 64), { model });
  assert.equal(png.decode(again.png).width, 256, "usable after a cancel");
});
test("the tool is found next to sd-server", () => {
  assert.equal(cliPath(path.join("C:", "x", "engine", "sd-server.exe")), path.join("C:", "x", "engine", "sd-cli.exe"));
  assert.equal(cliPath("/opt/sd/sd-server"), "/opt/sd/sd-cli");
});
