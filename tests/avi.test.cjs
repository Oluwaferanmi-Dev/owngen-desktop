const test = require("node:test");
const assert = require("node:assert/strict");
const avi = require("../lib/avi.cjs");

const jpeg = (n, extra = 0) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(n + extra, n), Buffer.from([0xff, 0xd9])]);

test("reads back the frames, size and frame rate it wrote", () => {
  const frames = [jpeg(10), jpeg(11), jpeg(12), jpeg(13, 1)];          // odd and even lengths (padding)
  const clip = avi.parse(avi.build(frames, { width: 832, height: 480, fps: 16 }));
  assert.equal(clip.width, 832); assert.equal(clip.height, 480); assert.equal(clip.fps, 16);
  assert.equal(clip.frames.length, 4);
  clip.frames.forEach((f, i) => assert.ok(f.equals(frames[i]), `frame ${i}`));
});
test("reads files whose RIFF size was left at 0 by a streaming writer", () => {
  const buf = avi.build([jpeg(5), jpeg(6)], { width: 64, height: 36 });
  buf.writeUInt32LE(0, 4);
  assert.equal(avi.parse(buf).frames.length, 2);
});
test("keeps the frames before a truncated end", () => {
  const buf = avi.build([jpeg(50), jpeg(50), jpeg(50)], { width: 64, height: 36 });
  const cut = buf.subarray(0, buf.indexOf("idx1") - 20);   // the last frame is cut off
  assert.equal(avi.parse(cut).frames.length, 2);
});
test("refuses data that is not an AVI file", () => {
  assert.throws(() => avi.parse(Buffer.from("RIFF\0\0\0\0WAVEfmt ")), /not an AVI/);
  assert.throws(() => avi.parse(Buffer.alloc(4)), /not an AVI/);
});
