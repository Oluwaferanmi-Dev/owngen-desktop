// Encoder self-test, used by CI on a real Windows machine (no GPU needed):
//   OWNGEN_SELFTEST=encoder OWNGEN_SELFTEST_OUT=result.json OwnGen.exe
// Makes 33 test frames, saves them as an MP4 with the same code as real clips, then plays the
// file back in Chromium and writes what happened to OWNGEN_SELFTEST_OUT as JSON.
const fs = require("node:fs");

function frames(nativeImage, { width, height, count }) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const bgra = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = (y * width + x) * 4;
        bgra[p] = (x + i * 8) & 255; bgra[p + 1] = (y + i * 4) & 255; bgra[p + 2] = (i * 7) & 255; bgra[p + 3] = 255;
      }
    }
    out.push(nativeImage.createFromBitmap(bgra, { width, height }).toJPEG(90));
  }
  return out;
}

async function play(BrowserWindow, mp4) {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  try {
    await win.loadURL("about:blank");
    return await win.webContents.executeJavaScript(`new Promise((resolve) => {
      const v = document.createElement("video");
      v.muted = true;
      v.onloadeddata = () => resolve({ ok: true, width: v.videoWidth, height: v.videoHeight, duration: v.duration });
      v.onerror = () => resolve({ ok: false, error: "playback error " + (v.error && v.error.code) });
      setTimeout(() => resolve({ ok: false, error: "playback timed out" }), 20000);
      v.src = "data:video/mp4;base64,${mp4.toString("base64")}";
    })`);
  } finally { win.destroy(); }
}

async function run({ app, BrowserWindow, nativeImage, encode, out }) {
  const result = { electron: process.versions.electron, platform: process.platform, arch: process.arch };
  try {
    const width = 832, height = 480, fps = 16;
    const t0 = Date.now();
    const enc = await encode(frames(nativeImage, { width, height, count: 33 }), { width, height, fps });
    Object.assign(result, { encoded: true, encoder: enc.encoder, bytes: enc.mp4.length, encodeMs: Date.now() - t0 });
    result.playback = await play(BrowserWindow, enc.mp4);
    result.ok = !!result.playback.ok && result.playback.width === width && result.playback.height === height && Math.abs(result.playback.duration - 33 / fps) < 0.1;
  } catch (e) {
    Object.assign(result, { ok: false, error: e.message });
  }
  fs.writeFileSync(out, JSON.stringify(result, null, 1));
  app.exit(result.ok ? 0 : 1);
}

module.exports = { run, frames };
