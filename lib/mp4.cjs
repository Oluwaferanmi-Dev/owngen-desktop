// Minimal MP4 writer for one H.264 video track, in the layout phones and messaging apps expect:
// ftyp, then moov (the index, first, so playback can start before the whole file is read), then
// mdat. Samples are H.264 access units in AVCC form (length-prefixed NAL units), as WebCodecs'
// VideoEncoder produces with { avc: { format: "avc" } }; `avcC` is its decoderConfig.description.
// Works with Uint8Array only, so it runs in the encoder window as well as in Node (tests).

const enc = new TextEncoder();

function u32(n) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0); return b; }
function u16(n) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, n & 0xffff); return b; }
function concat(parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
function box(type, ...parts) {
  const body = concat(parts);
  return concat([u32(8 + body.length), enc.encode(type), body]);
}
const full = (type, version, flags, ...parts) => box(type, new Uint8Array([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]), ...parts);
const zeros = (n) => new Uint8Array(n);
// Identity transformation matrix (16.16 and 2.30 fixed point).
const MATRIX = concat([u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000)]);

/**
 * @param {{ width: number, height: number, fps: number, avcC: Uint8Array,
 *           samples: { data: Uint8Array, key: boolean }[] }} track
 * @returns {Uint8Array} the complete .mp4 file
 */
function mux({ width, height, fps, avcC, samples }) {
  if (!samples.length) throw new Error("no frames to write");
  if (!avcC || !avcC.length) throw new Error("missing H.264 decoder configuration");
  if (!samples[0].key) throw new Error("the first frame must be a key frame");
  const fpsInt = Math.round(fps);
  const timescale = fpsInt * 1000, delta = 1000;
  const duration = samples.length * delta;                // in the media timescale
  const movieMs = Math.round((samples.length / fpsInt) * 1000);

  const ftyp = box("ftyp", enc.encode("isom"), u32(0x200), enc.encode("isomiso2avc1mp41"));
  const avc1 = box("avc1", zeros(6), u16(1), zeros(16), u16(width), u16(height),
    u32(0x00480000), u32(0x00480000), u32(0), u16(1), zeros(32), u16(0x18), u16(0xffff), box("avcC", avcC));
  const keys = samples.map((s, i) => (s.key ? i + 1 : 0)).filter(Boolean);
  const stblFor = (offset) => box("stbl",
    full("stsd", 0, 0, u32(1), avc1),
    full("stts", 0, 0, u32(1), u32(samples.length), u32(delta)),
    full("stss", 0, 0, u32(keys.length), ...keys.map(u32)),
    full("stsc", 0, 0, u32(1), u32(1), u32(samples.length), u32(1)),          // one chunk holds every frame
    full("stsz", 0, 0, u32(0), u32(samples.length), ...samples.map((s) => u32(s.data.length))),
    full("stco", 0, 0, u32(1), u32(offset)));
  const moovFor = (offset) => box("moov",
    full("mvhd", 0, 0, u32(0), u32(0), u32(1000), u32(movieMs), u32(0x00010000), u16(0x0100), zeros(10), MATRIX, zeros(24), u32(2)),
    box("trak",
      full("tkhd", 0, 3, u32(0), u32(0), u32(1), u32(0), u32(movieMs), zeros(8), u16(0), u16(0), u16(0), u16(0), MATRIX,
        u32(width << 16), u32(height << 16)),
      box("mdia",
        full("mdhd", 0, 0, u32(0), u32(0), u32(timescale), u32(duration), u16(0x55c4), u16(0)),   // language "und"
        full("hdlr", 0, 0, u32(0), enc.encode("vide"), zeros(12), enc.encode("VideoHandler\0")),
        box("minf",
          full("vmhd", 0, 1, zeros(8)),
          box("dinf", full("dref", 0, 0, u32(1), full("url ", 0, 1))),
          stblFor(offset)))));
  // The index stores where the frames start, which depends on the index's own size: measure it
  // with a placeholder first (the size does not change with the value).
  const moovSize = moovFor(0).length;
  const dataSize = samples.reduce((n, s) => n + s.data.length, 0);
  const mdatHead = concat([u32(8 + dataSize), enc.encode("mdat")]);
  const moov = moovFor(ftyp.length + moovSize + mdatHead.length);
  return concat([ftyp, moov, mdatHead, ...samples.map((s) => s.data)]);
}

module.exports = { mux };
