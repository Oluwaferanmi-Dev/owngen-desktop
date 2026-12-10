// Small PNG helpers: CRC-32, reading/writing 8-bit RGB(A) images, and adding text chunks.
// Pure JavaScript so they behave the same in Node tests, Electron and the fake engine.
const zlib = require("node:zlib");

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf, crc = 0) {
  let c = ~crc >>> 0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function isPng(buf) {
  return Buffer.isBuffer(buf) && buf.length > 8 && buf.subarray(0, 8).equals(SIGNATURE);
}

// Iterate chunks as { type, data, start, end } (end is the offset after the CRC).
function* chunks(buf) {
  let off = 8;
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("latin1", off + 4, off + 8);
    const end = off + 12 + len;
    if (end > buf.length) throw new Error("truncated PNG");
    yield { type, data: buf.subarray(off + 8, off + 8 + len), start: off, end };
    off = end;
    if (type === "IEND") return;
  }
}

// Adds tEXt (Latin-1) or iTXt (UTF-8) chunks just before IEND.
function addText(buf, entries) {
  if (!isPng(buf)) throw new Error("not a PNG");
  let iend = -1;
  for (const c of chunks(buf)) if (c.type === "IEND") iend = c.start;
  if (iend < 0) throw new Error("PNG has no IEND");
  const extra = Object.entries(entries).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => {
    const text = String(v);
    // eslint-disable-next-line no-control-regex
    if (/^[\x20-\x7e\n]*$/.test(text)) return chunk("tEXt", Buffer.concat([Buffer.from(k, "latin1"), Buffer.from([0]), Buffer.from(text, "latin1")]));
    return chunk("iTXt", Buffer.concat([Buffer.from(k, "latin1"), Buffer.from([0, 0, 0, 0, 0]), Buffer.from(text, "utf8")]));
  });
  return Buffer.concat([buf.subarray(0, iend), ...extra, buf.subarray(iend)]);
}

function readText(buf) {
  const out = {};
  for (const c of chunks(buf)) {
    if (c.type === "tEXt") { const z = c.data.indexOf(0); out[c.data.toString("latin1", 0, z)] = c.data.toString("latin1", z + 1); }
    if (c.type === "iTXt") {
      const z = c.data.indexOf(0);
      let p = z + 3;                 // skip compression flag + method
      p = c.data.indexOf(0, p) + 1;  // language tag
      p = c.data.indexOf(0, p) + 1;  // translated keyword
      out[c.data.toString("latin1", 0, z)] = c.data.toString("utf8", p);
    }
  }
  return out;
}

// Decodes 8-bit, non-interlaced greyscale/RGB/RGBA PNGs (what stable-diffusion.cpp writes) to RGB.
function decode(buf) {
  if (!isPng(buf)) throw new Error("not a PNG");
  let width = 0, height = 0, depth = 0, colorType = 0, interlace = 0;
  const idat = [];
  for (const c of chunks(buf)) {
    if (c.type === "IHDR") {
      width = c.data.readUInt32BE(0); height = c.data.readUInt32BE(4);
      depth = c.data[8]; colorType = c.data[9]; interlace = c.data[12];
    } else if (c.type === "IDAT") idat.push(c.data);
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!width || !height || depth !== 8 || !channels || interlace !== 0) throw new Error(`unsupported PNG (type ${colorType}, depth ${depth}, interlace ${interlace})`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) throw new Error("truncated PNG data");
  const px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1, dst = y * stride, prev = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[dst + x - channels] : 0;
      const b = y > 0 ? px[prev + x] : 0;
      const c = x >= channels && y > 0 ? px[prev + x - channels] : 0;
      let v = raw[src + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error("bad PNG filter");
      px[dst + x] = v & 0xff;
    }
  }
  if (channels === 3) return { width, height, rgb: px };
  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0, j = 0; i < px.length; i += channels, j += 3) {
    if (channels <= 2) { rgb[j] = rgb[j + 1] = rgb[j + 2] = px[i]; }
    else { rgb[j] = px[i]; rgb[j + 1] = px[i + 1]; rgb[j + 2] = px[i + 2]; }
  }
  return { width, height, rgb };
}

// Encodes 8-bit RGB pixels (used by the fake engine and tests).
function encode(width, height, rgb) {
  const stride = width * 3;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([SIGNATURE, chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

module.exports = { crc32, isPng, addText, readText, decode, encode };
