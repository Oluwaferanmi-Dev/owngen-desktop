// Turns a clip's JPEG frames into an MP4 (H.264) file. Electron's own Chromium encoder does the
// work in a hidden window (encoder.html), so OwnGen ships no video codec of its own. The window
// is created for one clip and closed straight after, and it only ever sees frames that already
// passed the content filter.
const path = require("node:path");
const crypto = require("node:crypto");

const TIMEOUT_MS = 5 * 60 * 1000;

class EncodeError extends Error {
  constructor(message) { super(message); this.code = "encode_failed"; }
}

const isMp4 = (b) => b.length > 64 && b.toString("latin1", 4, 8) === "ftyp";

function create({ BrowserWindow, ipcMain, dir, log }) {
  return async function encode(frames, { width, height, fps }) {
    const win = new BrowserWindow({
      show: false, width: 320, height: 240,
      webPreferences: { preload: path.join(dir, "encoder-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    const id = crypto.randomUUID();
    let onDone, timer;
    try {
      await win.loadFile(path.join(dir, "encoder.html"));
      const msg = await new Promise((resolve, reject) => {
        onDone = (event, m) => { if (event.sender === win.webContents && m && m.id === id) resolve(m); };
        ipcMain.on("encoder:done", onDone);
        win.webContents.once("render-process-gone", (_e, d) => reject(new EncodeError(`The video encoder stopped (${d.reason}).`)));
        timer = setTimeout(() => reject(new EncodeError("The video encoder took too long.")), TIMEOUT_MS);
        win.webContents.send("encoder:job", { id, frames, width, height, fps });
      });
      if (!msg.ok) { log?.warn(`encoder: ${msg.error}`); throw new EncodeError("This PC could not save the clip as an MP4 video."); }
      const mp4 = Buffer.from(msg.mp4.buffer, msg.mp4.byteOffset, msg.mp4.byteLength);
      if (!isMp4(mp4)) throw new EncodeError("The video encoder returned a damaged file.");
      return { mp4, encoder: msg.encoder, ms: msg.ms };
    } finally {
      clearTimeout(timer);
      if (onDone) ipcMain.removeListener("encoder:done", onDone);
      if (!win.isDestroyed()) win.destroy();
    }
  };
}

module.exports = { create, EncodeError, isMp4 };
