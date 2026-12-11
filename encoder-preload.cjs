// Preload for the hidden video encoder window (see lib/encoder.cjs). It only receives frames
// from the app and sends the finished file back; it has no other access.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("encoderHost", {
  onJob: (fn) => ipcRenderer.on("encoder:job", (_e, job) => fn(job)),
  done: (msg) => ipcRenderer.send("encoder:done", msg),
});
