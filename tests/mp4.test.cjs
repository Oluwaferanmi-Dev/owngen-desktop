const test = require("node:test");
const assert = require("node:assert/strict");
const { mux } = require("../lib/mp4.cjs");

// Walks top-level and nested boxes into { type, start, size, body } records.
function boxes(buf, start = 0, end = buf.length) {
  const out = [];
  for (let at = start; at + 8 <= end;) {
    const size = buf.readUInt32BE(at), type = buf.toString("latin1", at + 4, at + 8);
    if (size < 8) break;
    out.push({ type, start: at, size, body: at + 8 });
    at += size;
  }
  return out;
}
const find = (buf, pathTypes) => {
  let list = boxes(buf), b;
  for (const t of pathTypes) {
    b = list.find((x) => x.type === t);
    assert.ok(b, `box ${t}`);
    const skip = { stsd: 8 }[t] || 0;
    list = boxes(buf, b.body + skip, b.start + b.size);
  }
  return b;
};

const samples = [
  { data: Buffer.from([0, 0, 0, 3, 0x65, 1, 2]), key: true },
  { data: Buffer.from([0, 0, 0, 2, 0x41, 9]), key: false },
  { data: Buffer.from([0, 0, 0, 4, 0x41, 7, 7, 7]), key: false },
  { data: Buffer.from([0, 0, 0, 2, 0x65, 5]), key: true },
];
const avcC = Buffer.from([1, 0x42, 0xe0, 0x1f, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0xe0, 0x1f, 1, 0, 4, 0x68, 0xce, 0x3c, 0x80]);

test("writes ftyp, then the index, then the frames, with offsets that point at the frames", () => {
  const buf = Buffer.from(mux({ width: 832, height: 480, fps: 16, avcC, samples }));
  assert.deepEqual(boxes(buf).map((b) => b.type), ["ftyp", "moov", "mdat"]);
  const stco = find(buf, ["moov", "trak", "mdia", "minf", "stbl", "stco"]);
  const first = buf.readUInt32BE(stco.body + 8);
  assert.ok(buf.subarray(first, first + samples[0].data.length).equals(samples[0].data));
  const stsz = find(buf, ["moov", "trak", "mdia", "minf", "stbl", "stsz"]);
  assert.equal(buf.readUInt32BE(stsz.body + 8), 4);
  assert.deepEqual([0, 1, 2, 3].map((i) => buf.readUInt32BE(stsz.body + 12 + i * 4)), samples.map((s) => s.data.length));
  const stss = find(buf, ["moov", "trak", "mdia", "minf", "stbl", "stss"]);
  assert.equal(buf.readUInt32BE(stss.body + 4), 2);
  assert.deepEqual([buf.readUInt32BE(stss.body + 8), buf.readUInt32BE(stss.body + 12)], [1, 4]);
  const mdat = boxes(buf).find((b) => b.type === "mdat");
  assert.equal(mdat.start + mdat.size, buf.length);
});
test("stores the size, timing and H.264 configuration", () => {
  const buf = Buffer.from(mux({ width: 480, height: 832, fps: 16, avcC, samples }));
  const mdhd = find(buf, ["moov", "trak", "mdia", "mdhd"]);
  assert.equal(buf.readUInt32BE(mdhd.body + 12), 16000);         // timescale
  assert.equal(buf.readUInt32BE(mdhd.body + 16), 4000);          // 4 frames x 1000
  const mvhd = find(buf, ["moov", "mvhd"]);
  assert.equal(buf.readUInt32BE(mvhd.body + 16), 250);           // 4 frames at 16 fps = 250 ms
  const tkhd = find(buf, ["moov", "trak", "tkhd"]);
  assert.equal(buf.readUInt32BE(tkhd.body + 76) >>> 16, 480);
  assert.equal(buf.readUInt32BE(tkhd.body + 80) >>> 16, 832);
  const avc1 = find(buf, ["moov", "trak", "mdia", "minf", "stbl", "stsd", "avc1"]);
  assert.equal(buf.readUInt16BE(avc1.body + 24), 480);
  const at = buf.indexOf("avcC", avc1.body);
  assert.ok(buf.subarray(at + 4, at + 4 + avcC.length).equals(avcC));
});
test("refuses clips it cannot write correctly", () => {
  assert.throws(() => mux({ width: 64, height: 64, fps: 16, avcC, samples: [] }), /no frames/);
  assert.throws(() => mux({ width: 64, height: 64, fps: 16, avcC: new Uint8Array(0), samples }), /decoder configuration/);
  assert.throws(() => mux({ width: 64, height: 64, fps: 16, avcC, samples: samples.slice(1) }), /key frame/);
});
