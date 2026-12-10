const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { extract, list, fileCrc } = require("../lib/unzip.cjs");
const { crc32 } = require("../lib/png.cjs");
const { makeZip } = require("./helpers/zip.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "og-zip-"));
const write = (buf) => { const f = path.join(tmp(), "a.zip"); fs.writeFileSync(f, buf); return f; };

test("extracts deflated and stored entries, including folders, and reports sizes and CRCs", async () => {
  const big = crypto.randomBytes(300_000);
  for (const method of [8, 0]) {
    const zip = write(makeZip({ "sd-server.exe": big, "docs/": null, "docs/LICENSE.txt": "MIT", "empty.dll": "" }, { method }));
    const dest = tmp();
    const out = await extract(zip, dest);
    assert.ok(fs.readFileSync(path.join(dest, "sd-server.exe")).equals(big));
    assert.equal(fs.readFileSync(path.join(dest, "docs/LICENSE.txt"), "utf8"), "MIT");
    assert.equal(fs.statSync(path.join(dest, "empty.dll")).size, 0);
    assert.deepEqual(out.map((f) => f.path).sort(), ["docs/LICENSE.txt", "empty.dll", "sd-server.exe"]);
    assert.equal(out.find((f) => f.path === "sd-server.exe").crc, crc32(big));
    assert.equal(await fileCrc(path.join(dest, "sd-server.exe")), crc32(big));
    assert.equal(fs.readdirSync(dest).some((f) => f.endsWith(".part")), false);
  }
});
test("reports progress up to the total size", async () => {
  const zip = write(makeZip({ a: crypto.randomBytes(200_000), b: crypto.randomBytes(100_000) }));
  let last = null;
  await extract(zip, tmp(), { onProgress: (done, total) => { last = [done, total]; } });
  assert.deepEqual(last, [300_000, 300_000]);
});
test("refuses paths that escape the folder", async () => {
  for (const name of ["../evil.dll", "a/../../evil.dll", "/abs.dll", "C:/win.dll", "..\\evil.dll"]) {
    await assert.rejects(list(write(makeZip({ [name]: "x" }))), /unsafe path/);
  }
});
test("detects damaged data and leaves no partial file", async () => {
  const buf = makeZip({ "x.dll": crypto.randomBytes(50_000) }, { method: 0 });
  buf[30 + 5 + 100] ^= 0xff;   // flip a byte inside the stored data
  const dest = tmp();
  await assert.rejects(extract(write(buf), dest), /damaged/);
  assert.deepEqual(fs.readdirSync(dest), []);
});
test("rejects files that are not ZIPs", async () => {
  await assert.rejects(list(write(Buffer.from("not a zip at all, just text"))), /not a ZIP/);
});
test("can be cancelled", async () => {
  const ac = new AbortController(); ac.abort();
  await assert.rejects(extract(write(makeZip({ a: "x" })), tmp(), { signal: ac.signal }), /Cancelled/);
});
