// Minimal, streaming ZIP extractor for the engine download (stored and deflated entries).
// Every entry's CRC-32 and size are checked. Paths that would escape the target folder,
// encrypted entries and ZIP64 archives are refused (the engine archives need none of them).
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const zlib = require("node:zlib");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { crc32: jsCrc32 } = require("./png.cjs");

const crc32 = typeof zlib.crc32 === "function" ? zlib.crc32 : jsCrc32;

class ZipError extends Error {}

async function readAt(fh, offset, length) {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await fh.read(buf, 0, length, offset);
  return buf.subarray(0, bytesRead);
}

function safeName(name) {
  const n = name.replace(/\\/g, "/");
  if (!n || n.startsWith("/") || /^[a-zA-Z]:/.test(n) || n.split("/").some((p) => p === "..")) throw new ZipError(`unsafe path in archive: ${name}`);
  return n;
}

async function list(zipFile) {
  const fh = await fsp.open(zipFile, "r");
  try {
    const { size } = await fh.stat();
    const tailLen = Math.min(size, 22 + 65535);
    const tail = await readAt(fh, size - tailLen, tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new ZipError("not a ZIP file (no end record)");
    const count = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipError("ZIP64 archives are not supported");
    if (cdOffset + cdSize > size) throw new ZipError("corrupt ZIP (central directory out of range)");
    const cd = await readAt(fh, cdOffset, cdSize);
    const entries = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new ZipError("corrupt ZIP (bad central directory)");
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      const compSize = cd.readUInt32LE(p + 20);
      const size = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28), extraLen = cd.readUInt16LE(p + 30), commentLen = cd.readUInt16LE(p + 32);
      const localOffset = cd.readUInt32LE(p + 42);
      const name = cd.toString(flags & 0x800 ? "utf8" : "latin1", p + 46, p + 46 + nameLen);
      if (compSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) throw new ZipError("ZIP64 entries are not supported");
      if (flags & 1) throw new ZipError(`encrypted entry: ${name}`);
      if (method !== 0 && method !== 8) throw new ZipError(`unsupported compression (${method}) for ${name}`);
      entries.push({ name: safeName(name), dir: name.endsWith("/"), method, crc, compSize, size, localOffset });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  } finally {
    await fh.close();
  }
}

// Extracts zipFile into destDir. Returns [{ path, size, crc }] for the files written.
async function extract(zipFile, destDir, { signal, onProgress } = {}) {
  const entries = await list(zipFile);
  const total = entries.reduce((n, e) => n + e.size, 0);
  let done = 0;
  const out = [];
  const fh = await fsp.open(zipFile, "r");
  try {
    for (const e of entries) {
      if (signal?.aborted) throw new ZipError("Cancelled");
      const target = path.join(destDir, e.name);
      if (e.dir) { await fsp.mkdir(target, { recursive: true }); continue; }
      await fsp.mkdir(path.dirname(target), { recursive: true });
      const local = await readAt(fh, e.localOffset, 30);
      if (local.length < 30 || local.readUInt32LE(0) !== 0x04034b50) throw new ZipError(`corrupt ZIP (bad local header for ${e.name})`);
      const dataStart = e.localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      const part = target + ".part";
      let crc = 0, written = 0;
      const check = new Transform({
        transform(chunk, _enc, cb) {
          crc = crc32(chunk, crc); written += chunk.length; done += chunk.length;
          onProgress?.(done, total);
          cb(null, chunk);
        },
      });
      const stages = [];
      if (e.compSize > 0) stages.push(fs.createReadStream(zipFile, { start: dataStart, end: dataStart + e.compSize - 1 }));
      else stages.push(require("node:stream").Readable.from([]));
      if (e.method === 8) stages.push(zlib.createInflateRaw());
      stages.push(check, fs.createWriteStream(part));
      try {
        await pipeline(...stages, signal ? { signal } : {});
      } catch (err) {
        await fsp.rm(part, { force: true });
        if (signal?.aborted) throw new ZipError("Cancelled");
        throw new ZipError(`could not extract ${e.name}: ${err.message}`);
      }
      if (written !== e.size || (crc >>> 0) !== e.crc) {
        await fsp.rm(part, { force: true });
        throw new ZipError(`${e.name} is damaged (size or checksum mismatch)`);
      }
      await fsp.rename(part, target);
      out.push({ path: e.name, size: e.size, crc: e.crc });
    }
  } finally {
    await fh.close();
  }
  return out;
}

// CRC-32 of a file on disk, to re-check extracted files during a repair.
async function fileCrc(file) {
  let crc = 0;
  for await (const chunk of fs.createReadStream(file)) crc = crc32(chunk, crc);
  return crc >>> 0;
}

module.exports = { list, extract, fileCrc, ZipError };
