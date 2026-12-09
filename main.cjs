const { app, BrowserWindow, ipcMain, shell, dialog, clipboard, nativeImage, Menu } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const crypto = require("node:crypto");
const log = require("./lib/log.cjs");
const store = require("./lib/store.cjs");
const params = require("./lib/params.cjs");
const hardware = require("./lib/hardware.cjs");
const { layout } = require("./lib/paths.cjs");
const { create: createSetup } = require("./lib/setup.cjs");
const { create: createHistory } = require("./lib/history.cjs");
const { EngineWorker } = require("./lib/worker.cjs");

if (!app.requestSingleInstanceLock()) app.quit();

const paths = layout();
let win = null;
let hw = null;            // last hardware assessment
let setupAbort = null;
let generating = false;
let history, settingsFile, worker, setup, dataDir;

const send = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };
const outputDir = () => path.join(app.getPath("pictures"), "OwnGen");

// Every handler returns {ok:true,value} or {ok:false,code,message}; it never throws across IPC.
function handle(name, fn) {
  ipcMain.handle(name, async (event, ...args) => {
    if (!win || event.senderFrame !== win.webContents.mainFrame) return { ok: false, code: "forbidden", message: "Request refused." };
    try {
      return { ok: true, value: await fn(...args) };
    } catch (err) {
      if (!(err.code || err instanceof params.ParamError)) log.error(`${name}: ${err.stack || err}`);
      return { ok: false, code: err.code || (err instanceof params.ParamError ? "bad_params" : "failed"), message: err.message || "Something went wrong." };
    }
  });
}

const dataUrl = async (file, mime) => `data:${mime};base64,${await fsp.readFile(file, "base64")}`;

async function makeThumb(src, dest) {
  const img = nativeImage.createFromPath(src);
  if (img.isEmpty()) throw new Error("unreadable image");
  await fsp.writeFile(dest, img.resize({ width: 288, quality: "good" }).toJPEG(82));
}

function getSettings() { return store.read(settingsFile, {}); }

async function diagnostics() {
  const hwNow = hw || (await hardware.probe());
  const lines = [
    `OwnGen ${app.getVersion()} · Electron ${process.versions.electron} · ${os.type()} ${os.release()} ${os.arch()}`,
    `RAM ${(os.totalmem() / 1024 ** 3).toFixed(1)} GB · free disk ${(((hardware.freeBytes(paths.root)) || 0) / 1024 ** 3).toFixed(1)} GB`,
    `GPU ${hwNow.gpu ? `${hwNow.gpu.name}, ${hwNow.gpu.vramMb} MiB, driver ${hwNow.gpu.driver}` : "none detected"} · status ${hwNow.status}`,
    `Setup ${JSON.stringify(setup.state())} · video ${JSON.stringify({ ...setup.videoState(), labs: !!getSettings().labs?.video })}`,
    `Engine ${JSON.stringify(worker.info ? { cuda: worker.info.cuda, gpu: worker.info.gpu, vram_mb: worker.info.vram_mb } : null)}`,
    `Engine last error ${JSON.stringify(worker.lastError)}`,
    "--- log ---", log.tail(80),
  ];
  return lines.join("\n");
}

function registerIpc() {
  handle("state:get", async () => {
    hw = hw || (await hardware.probe());
    return {
      version: app.getVersion(), hardware: hw, setup: setup.state(),
      presets: { quality: params.QUALITY, sizes: params.SIZES, styles: params.STYLES, defaults: params.DEFAULTS,
        videoQuality: params.VIDEO_QUALITY, videoSizes: params.VIDEO_SIZES, video: params.VIDEO },
      settings: getSettings(), outputDir: outputDir(), root: paths.root, video: setup.videoState(),
    };
  });
  handle("hardware:refresh", async () => { hw = await hardware.probe(); return hw; });

  handle("setup:start", async (opts) => {
    if (setup.isRunning()) return;
    if (generating) throw Object.assign(new Error("Wait for the current image to finish."), { code: "busy" });
    await worker.stop();
    setupAbort = new AbortController();
    // Run in the background; progress arrives as events.
    setup.run({ emit: (e) => send("setup:event", e), signal: setupAbort.signal, repair: !!(opts && opts.repair) }).catch(() => {});
  });
  handle("setup:cancel", async () => { setupAbort?.abort(); });

  // Video add-on (Labs)
  handle("video:install", async (opts) => {
    if (setup.isRunning()) return;
    if (generating) throw Object.assign(new Error("Wait for the current generation to finish."), { code: "busy" });
    await worker.stop();
    setupAbort = new AbortController();
    setup.runVideo({ emit: (e) => send("video:event", e), signal: setupAbort.signal, repair: !!(opts && opts.repair) }).catch(() => {});
  });
  handle("video:state", async () => setup.videoState());

  handle("gen:video", async (input) => {
    if (!getSettings().labs?.video) throw Object.assign(new Error("Turn on video in Labs first."), { code: "disabled" });
    if (generating) throw Object.assign(new Error("Something is already being generated."), { code: "busy" });
    if (setup.isRunning()) throw Object.assign(new Error("Setup is still running."), { code: "busy" });
    if (!setup.state().ready) throw Object.assign(new Error("Finish setup first."), { code: "not_ready" });
    if (!setup.videoState().installed) throw Object.assign(new Error("Install the video add-on first."), { code: "video_missing" });
    hw = hw || (await hardware.probe());
    if (!hw.ok) throw Object.assign(new Error(hw.detail), { code: hw.status });
    const { engine, record } = params.buildVideo(input, hw.videoLimits);
    generating = true;
    try {
      await fsp.mkdir(outputDir(), { recursive: true });
      const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
      const id = crypto.randomBytes(2).toString("hex");
      const file = path.join(outputDir(), `OwnGen-${stamp}-${id}.mp4`);
      const poster = path.join(dataDir, "posters", `${stamp}-${id}.png`);
      const done = await worker.generateVideo(engine, file, poster, (e) => send("gen:event", e));
      const item = await history.add({ ...record, file: done.path, poster: done.poster, seed: done.seed, seconds: done.seconds,
        width: engine.width, height: engine.height, frames: done.frames, fps: done.fps });
      return { item: { ...item, missing: false }, src: await dataUrl(done.path, "video/mp4"), poster: await dataUrl(done.poster, "image/png") };
    } catch (err) {
      if (err.code === "filtered") err.message = "The safety filter blocked this video. Try rewording your prompt.";
      throw err;
    } finally {
      generating = false;
    }
  });

  handle("engine:warmup", async () => {
    if (!setup.state().ready || generating) return;
    send("engine:status", { status: "loading" });
    try {
      await worker.load();
      send("engine:status", { status: "ready" });
    } catch (err) {
      send("engine:status", { status: "error", code: err.code, message: err.message });
      throw err;
    }
  });

  handle("gen:start", async (input) => {
    if (generating) throw Object.assign(new Error("An image is already being generated."), { code: "busy" });
    if (setup.isRunning()) throw Object.assign(new Error("Setup is still running."), { code: "busy" });
    if (!setup.state().ready) throw Object.assign(new Error("Finish setup before generating images."), { code: "not_ready" });
    hw = hw || (await hardware.probe());
    if (!hw.ok) throw Object.assign(new Error(hw.detail), { code: hw.status });
    const { engine, record } = params.build(input, hw.limits);
    generating = true;
    try {
      await fsp.mkdir(outputDir(), { recursive: true });
      const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
      const file = path.join(outputDir(), `OwnGen-${stamp}-${crypto.randomBytes(2).toString("hex")}.png`);
      const done = await worker.generate(engine, file, (e) => send("gen:event", e));
      const item = await history.add({ ...record, file: done.path, seed: done.seed, seconds: done.seconds, width: engine.width, height: engine.height });
      return { item: { ...item, missing: false }, src: await dataUrl(done.path, "image/png") };
    } catch (err) {
      if (err.code === "filtered") err.message = "The safety filter blocked this image. Try rewording your prompt.";
      throw err;
    } finally {
      generating = false;
    }
  });
  handle("gen:cancel", async () => { worker.cancel(); });

  handle("history:list", async () => {
    const items = history.list();
    return Promise.all(items.map(async (i) => ({ ...i, thumbSrc: i.thumb && fs.existsSync(i.thumb) ? await dataUrl(i.thumb, "image/jpeg") : null })));
  });
  handle("history:image", async (id) => {
    const item = history.get(id);
    if (!item || !fs.existsSync(item.file)) throw Object.assign(new Error("This image file was moved or deleted."), { code: "missing" });
    return dataUrl(item.file, item.kind === "video" ? "video/mp4" : "image/png");
  });
  handle("history:reveal", async (id) => {
    const item = history.get(id);
    if (!item) return;
    if (fs.existsSync(item.file)) shell.showItemInFolder(item.file); else shell.openPath(outputDir());
  });
  handle("history:open", async (id) => {
    const item = history.get(id);
    if (item && fs.existsSync(item.file)) { const err = await shell.openPath(item.file); if (err) throw new Error(err); }
  });
  handle("history:saveAs", async (id) => {
    const item = history.get(id);
    if (!item || !fs.existsSync(item.file)) throw Object.assign(new Error("This image file was moved or deleted."), { code: "missing" });
    const filters = item.kind === "video" ? [{ name: "MP4 video", extensions: ["mp4"] }] : [{ name: "PNG image", extensions: ["png"] }];
    const r = await dialog.showSaveDialog(win, { defaultPath: path.basename(item.file), filters });
    if (r.canceled || !r.filePath) return false;
    await fsp.copyFile(item.file, r.filePath);
    return true;
  });
  handle("history:copy", async (id) => {
    const item = history.get(id);
    if (!item || !fs.existsSync(item.file)) throw Object.assign(new Error("This image file was moved or deleted."), { code: "missing" });
    if (item.kind === "video") throw Object.assign(new Error("Videos can’t be copied to the clipboard. Use Save as instead."), { code: "unsupported" });
    clipboard.writeImage(nativeImage.createFromPath(item.file));
  });
  handle("history:remove", async (id, deleteFile) => {
    const item = history.remove(id);
    if (item && deleteFile && fs.existsSync(item.file)) await shell.trashItem(item.file).catch(() => fsp.rm(item.file, { force: true }));
  });
  handle("history:clear", async () => { history.clear(); });
  handle("folder:open", async () => { await fsp.mkdir(outputDir(), { recursive: true }); await shell.openPath(outputDir()); });

  handle("settings:set", async (patch) => {
    if (!patch || typeof patch !== "object") return;
    store.write(settingsFile, { ...getSettings(), ...patch });
  });
  // Only fixed, known links can be opened; the renderer never supplies a URL.
  const LINKS = { modelLicense: "https://huggingface.co/spaces/CompVis/stable-diffusion-license" };
  handle("link:open", async (key) => { if (LINKS[key]) await shell.openExternal(LINKS[key]); });
  handle("diagnostics:copy", async () => { const text = await diagnostics(); clipboard.writeText(text); return text.length; });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 820, minHeight: 600, show: false,
    backgroundColor: "#0a1628", title: "OwnGen", autoHideMenuBar: true,
    icon: path.join(__dirname, "assets", "icon.png"),
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.once("ready-to-show", () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.on("closed", () => { win = null; });
  win.loadFile(path.join(__dirname, "index.html"));
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  const data = process.env.OWNGEN_USER_DATA || app.getPath("userData");
  dataDir = data;
  log.init(path.join(data, "logs"));
  log.info(`OwnGen ${app.getVersion()} starting (root ${paths.root})`);
  settingsFile = path.join(data, "settings.json");
  history = createHistory({ file: path.join(data, "history.json"), thumbDir: path.join(data, "thumbs"), makeThumb });
  worker = new EngineWorker({ python: paths.python, engine: paths.engine, cwd: paths.root, env: { OWNGEN_MODEL_DIR: paths.model, OWNGEN_VIDEO_DIR: paths.video, OWNGEN_RAM_MB: String(Math.round(os.totalmem() / 1024 ** 2)) }, log });
  setup = createSetup({ paths, hardware, log });
  registerIpc();
  createWindow();
});

app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => { setupAbort?.abort(); worker?.stop(); });
