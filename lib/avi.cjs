// Minimal AVI (RIFF) reader for the engine's video output. sd-server returns finished clips as
// MJPG AVI, where every frame is a complete JPEG, so the app can check frames with the content
// filter and pick a poster frame without a video decoder. `build` writes the same layout and is
// used by the tests and the fake engine.

const fourcc = (buf, at) => buf.toString("latin1", at, at + 4);

// Returns { width, height, fps, frames: Buffer[] } (each frame a JPEG).
function parse(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12 || fourcc(buf, 0) !== "RIFF" || fourcc(buf, 8) !== "AVI ") throw new Error("not an AVI file");
  const out = { width: 0, height: 0, fps: 0, frames: [] };
  // Walks chunks in [start, end); LISTs are entered so "movi" frames are found at any depth.
  const walk = (start, end, inMovi) => {
    let at = start;
    while (at + 8 <= end) {
      const id = fourcc(buf, at);
      const size = buf.readUInt32LE(at + 4);
      const body = at + 8;
      if (id === "LIST" || id === "RIFF") {
        if (body + 4 > buf.length) break;
        const type = fourcc(buf, body);
        walk(body + 4, Math.min(body + size, buf.length), inMovi || type === "movi");   // a cut-off list keeps its whole frames
      } else if (body + size > buf.length) {
        break;                                              // truncated chunk: keep what was read before it
      } else if (id === "avih" && size >= 40) {
        const usPerFrame = buf.readUInt32LE(body);
        if (usPerFrame > 0) out.fps = Math.round((1e6 / usPerFrame) * 1000) / 1000;
        out.width = buf.readUInt32LE(body + 32);
        out.height = buf.readUInt32LE(body + 36);
      } else if (inMovi && /^\d\dd[cb]$/.test(id) && size > 0) {
        out.frames.push(buf.subarray(body, body + size));
      }
      at = body + size + (size & 1);                       // chunks are padded to an even length
    }
  };
  // Some writers leave the RIFF size at 0 when they stream; then the whole buffer is read.
  const riff = buf.readUInt32LE(4);
  const end = riff > 4 && 8 + riff <= buf.length ? 8 + riff : buf.length;
  walk(12, end, false);
  // OpenDML files continue in further RIFF "AVIX" lists after the first one.
  let next = end + (end & 1);
  while (next + 12 <= buf.length && fourcc(buf, next) === "RIFF") {
    const size = buf.readUInt32LE(next + 4);
    walk(next + 12, Math.min(buf.length, next + 8 + size), false);
    next += 8 + size + (size & 1);
  }
  return out;
}

const chunk = (id, body) => {
  const head = Buffer.alloc(8);
  head.write(id, 0, "latin1");
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, body.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
};
const list = (type, parts) => chunk("LIST", Buffer.concat([Buffer.from(type, "latin1"), ...parts]));

function build(frames, { width, height, fps = 16 }) {
  const us = Math.round(1e6 / fps);
  const max = frames.reduce((m, f) => Math.max(m, f.length), 0);
  const avih = Buffer.alloc(56);
  avih.writeUInt32LE(us, 0); avih.writeUInt32LE(0x10, 12); avih.writeUInt32LE(frames.length, 16);
  avih.writeUInt32LE(1, 24); avih.writeUInt32LE(max, 28); avih.writeUInt32LE(width, 32); avih.writeUInt32LE(height, 36);
  const strh = Buffer.alloc(56);
  strh.write("vids", 0, "latin1"); strh.write("MJPG", 4, "latin1");
  strh.writeUInt32LE(1, 20); strh.writeUInt32LE(fps, 24); strh.writeUInt32LE(frames.length, 32); strh.writeUInt32LE(max, 36);
  const strf = Buffer.alloc(40);
  strf.writeUInt32LE(40, 0); strf.writeInt32LE(width, 4); strf.writeInt32LE(height, 8); strf.writeUInt16LE(1, 12);
  strf.writeUInt16LE(24, 14); strf.write("MJPG", 16, "latin1"); strf.writeUInt32LE(width * height * 3, 20);
  const movi = frames.map((f) => chunk("00dc", f));
  const idx = Buffer.alloc(16 * frames.length);
  let offset = 4;
  frames.forEach((f, i) => {
    idx.write("00dc", i * 16, "latin1"); idx.writeUInt32LE(0x10, i * 16 + 4); idx.writeUInt32LE(offset, i * 16 + 8); idx.writeUInt32LE(f.length, i * 16 + 12);
    offset += movi[i].length;
  });
  const body = Buffer.concat([Buffer.from("AVI ", "latin1"),
    list("hdrl", [chunk("avih", avih), list("strl", [chunk("strh", strh), chunk("strf", strf)])]),
    list("movi", movi), chunk("idx1", idx)]);
  return chunk("RIFF", body);
}

module.exports = { parse, build };
