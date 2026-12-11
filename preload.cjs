const { contextBridge, ipcRenderer } = require("electron");

const call = (name) => (...args) => ipcRenderer.invoke(name, ...args);
const subscribe = (channel) => (fn) => {
  const listener = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld("owngen", {
  getState: call("state:get"),
  refreshHardware: call("hardware:refresh"),
  startSetup: call("setup:start"),
  cancelSetup: call("setup:cancel"),
  warmup: call("engine:warmup"),
  generate: call("gen:start"),
  cancelGeneration: call("gen:cancel"),
  license: { activate: call("license:activate"), deactivate: call("license:deactivate") },
  video: { install: call("video:install"), cancel: call("video:cancel"), remove: call("video:remove"), generate: call("video:start") },
  extras: { install: call("extra:install"), cancel: call("extra:cancel") },
  source: { pick: call("source:pick"), fromHistory: call("source:fromHistory"), clear: call("source:clear") },
  upscale: { start: call("upscale:start"), cancel: call("upscale:cancel") },
  history: {
    list: call("history:list"), image: call("history:image"), reveal: call("history:reveal"),
    open: call("history:open"), saveAs: call("history:saveAs"), copy: call("history:copy"),
    remove: call("history:remove"), clear: call("history:clear"),
  },
  openFolder: call("folder:open"),
  setSettings: call("settings:set"),
  openLink: call("link:open"),
  copyDiagnostics: call("diagnostics:copy"),
  onSetup: subscribe("setup:event"),
  onGeneration: subscribe("gen:event"),
  onEngine: subscribe("engine:status"),
  onVideoPack: subscribe("video:event"),
  onExtra: subscribe("extra:event"),
  onLicense: subscribe("license:changed"),
});
