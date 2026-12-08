const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { create } = require("../lib/history.cjs");

const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-h-"));
  const mkH = () => create({ file: path.join(dir, "h.json"), thumbDir: path.join(dir, "t"), makeThumb: async (s, d) => fs.copyFileSync(s, d) });
  const img = (n) => { const f = path.join(dir, n); fs.writeFileSync(f, "png"); return f; };
  return { dir, mkH, img };
};

test("adds newest-first, persists across restarts", async () => {
  const { mkH, img } = setup();
  const h = mkH();
  await h.add({ file: img("a.png"), prompt: "one" });
  await h.add({ file: img("b.png"), prompt: "two" });
  assert.deepEqual(h.list().map((i) => i.prompt), ["two", "one"]);
  assert.deepEqual(mkH().list().map((i) => i.prompt), ["two", "one"]);
});
test("flags images whose file was removed", async () => {
  const { mkH, img } = setup();
  const h = mkH(), f = img("a.png");
  await h.add({ file: f, prompt: "x" });
  fs.rmSync(f);
  assert.equal(h.list()[0].missing, true);
});
test("remove deletes the entry and thumbnail", async () => {
  const { mkH, img } = setup();
  const h = mkH();
  const item = await h.add({ file: img("a.png"), prompt: "x" });
  assert.ok(fs.existsSync(item.thumb));
  h.remove(item.id);
  assert.equal(h.list().length, 0);
  assert.equal(fs.existsSync(item.thumb), false);
});
test("a failed thumbnail does not lose the entry", async () => {
  const { dir, img } = setup();
  const h = create({ file: path.join(dir, "h.json"), thumbDir: path.join(dir, "t"), makeThumb: async () => { throw new Error("bad"); } });
  const item = await h.add({ file: img("a.png"), prompt: "x" });
  assert.equal(item.thumb, null);
  assert.equal(h.list().length, 1);
});
test("a corrupt history file is set aside, not fatal", () => {
  const { dir, mkH } = setup();
  fs.writeFileSync(path.join(dir, "h.json"), "{not json");
  assert.deepEqual(mkH().list(), []);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith("h.json.corrupt-")));
});
