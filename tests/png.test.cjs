const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const png = require("../lib/png.cjs");

const pixels = (w, h) => { const b = Buffer.alloc(w * h * 3); for (let i = 0; i < b.length; i++) b[i] = (i * 37) & 0xff; return b; };

test("CRC-32 matches the standard check value", () => {
  assert.equal(png.crc32(Buffer.from("123456789")), 0xcbf43926);
  if (zlib.crc32) assert.equal(png.crc32(Buffer.from("hello")), zlib.crc32(Buffer.from("hello")));
});
test("encode then decode returns the same pixels", () => {
  const rgb = pixels(37, 21);
  const d = png.decode(png.encode(37, 21, rgb));
  assert.equal(d.width, 37); assert.equal(d.height, 21);
  assert.ok(d.rgb.equals(rgb));
});
test("decodes every PNG row filter", () => {
  // Build IDAT by hand with filters 0-4 so each unfilter path runs.
  const w = 4, h = 5, rgb = pixels(w, h), stride = w * 3;
  const raw = [];
  for (let y = 0; y < h; y++) {
    const f = y % 5; raw.push(f);
    for (let x = 0; x < stride; x++) {
      const v = rgb[y * stride + x], a = x >= 3 ? rgb[y * stride + x - 3] : 0, b = y ? rgb[(y - 1) * stride + x] : 0, c = x >= 3 && y ? rgb[(y - 1) * stride + x - 3] : 0;
      let pred = 0;
      if (f === 1) pred = a; else if (f === 2) pred = b; else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      raw.push((v - pred) & 0xff);
    }
  }
  const base = png.encode(w, h, rgb);
  // Swap the IDAT of a normal encode for the hand-filtered one.
  const chunks = [];
  let off = 8;
  while (off < base.length) { const len = base.readUInt32BE(off); chunks.push([base.toString("latin1", off + 4, off + 8), base.subarray(off + 8, off + 8 + len)]); off += 12 + len; }
  const mk = (type, data) => { const head = Buffer.alloc(8); head.writeUInt32BE(data.length); head.write(type, 4, "latin1"); const crc = Buffer.alloc(4); crc.writeUInt32BE(png.crc32(Buffer.concat([head.subarray(4), data]))); return Buffer.concat([head, data, crc]); };
  const buf = Buffer.concat([base.subarray(0, 8), ...chunks.map(([t, d]) => mk(t, t === "IDAT" ? zlib.deflateSync(Buffer.from(raw)) : d))]);
  assert.ok(png.decode(buf).rgb.equals(rgb));
});
test("adds text chunks that survive decoding, including non-Latin text", () => {
  const img = png.encode(8, 8, pixels(8, 8));
  const out = png.addText(img, { Software: "OwnGen", prompt: "Ọjà ní Èkó at sunset", seed: 42, skip: null });
  assert.deepEqual(png.readText(out), { Software: "OwnGen", prompt: "Ọjà ní Èkó at sunset", seed: "42" });
  assert.ok(png.decode(out).rgb.equals(png.decode(img).rgb));
});
test("rejects data that is not a PNG", () => {
  assert.throws(() => png.decode(Buffer.from("nope")), /not a PNG/);
  assert.throws(() => png.addText(Buffer.from("nope"), {}), /not a PNG/);
});
