const { app, BrowserWindow, ipcMain, shell, dialog, clipboard, nativeImage, Menu } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const crypto = require("node:crypto");
const log = require("./lib/log.cjs");
const store = require("./lib/store.cjs");
const params = require("./lib/params.cjs");
const hardwareLib = require("./lib/hardware.cjs");
const { layout } = require("./lib/paths.cjs");
const { create: createSetup } = require("./lib/setup.cjs");
const { create: createHistory } = require("./lib/history.cjs");
const { Engine, stageTimes } = require("./lib/engine.cjs");
const safetyLib = require("./lib/safety.cjs");
const png = require("./lib/png.cjs");

if (!app.requestSingleInstanceLock()) app.quit();

const paths = layout();
let win = null;
let hw = null;            // last hardware assessment
let setupAbort = null;
let generating = false;
let history, settingsFile, engine, setup, safety, dataDir;
const FAKE = process.env.OWNGEN_FAKE_ENGINE === "1";
// Same module, but every assessment honours the hidden pack switch (owngen-pack.txt / OWNGEN_PACK).
const hardware = { ...hardwareLib, probe: () => hardwareLib.probe({ pack: hardwareLib.packOverride(paths.root) }) };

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

// One line per finished image, kept in the log: stage timings and GPU memory use.
// Reads the whole log (and the previous one): engine start-ups write many lines between images.
function recentImages() {
  return log.all().split("\n").filter((l) => / INFO image: /.test(l)).slice(-12).map((l) => l.replace(" INFO image: ", " ")).join("\n");
}

function getSettings() { return store.read(settingsFile, {}); }

async function diagnostics() {
  const hwNow = hw || (await hardware.probe());
  const legacy = paths.legacy.filter((d) => fs.existsSync(d)).map((d) => path.basename(d));
  const lines = [
    `OwnGen ${app.getVersion()} · Electron ${process.versions.electron} · ${os.type()} ${os.release()} ${os.arch()}`,
    `RAM ${(os.totalmem() / 1024 ** 3).toFixed(1)} GB · free disk ${(((hardware.freeBytes(paths.root)) || 0) / 1024 ** 3).toFixed(1)} GB`,
    `GPU ${hwNow.gpu ? `${hwNow.gpu.name}, ${hwNow.gpu.vramMb} MiB, driver ${hwNow.gpu.driver}, compute ${hwNow.gpu.capability ?? "?"}` : "none detected"} · status ${hwNow.status} · tier ${hwNow.limits.tier}${hwNow.limits.forced ? " (chosen by hand: owngen-pack.txt / OWNGEN_PACK)" : ""}`,
    `Visual C++ runtime ${hardware.missingRuntime().length ? `missing: ${hardware.missingRuntime().join(", ")}` : "OK"}`,
    `Setup ${JSON.stringify(setup.state(hwNow.limits.tier))}${legacy.length ? ` · old-version folders: ${legacy.join(", ")}` : ""}`,
    `Engine ${JSON.stringify(engine.info)} · busy ${engine.busy}`,
    `Engine last error ${JSON.stringify(engine.lastError)}`,
    "--- engine output (last lines) ---", engine.tail.split(/\r?\n/).filter((l) => l.trim() && !/\|\s*\d+\/\d+/.test(l)).slice(-25).join("\n"),
    "--- recent images (newest last) ---", recentImages() || "none yet",
    "--- log ---", log.tail(300).split("\n").filter((l) => !/ INFO engine: \[I\] (loading|get_sigmas)/.test(l)).slice(-60).join("\n"),
  ];
  return lines.join("\n");
}

const err = (code, message) => Object.assign(new Error(message), { code });

async function ensureEngineConfigured() {
  hw = hw || (await hardware.probe());
  await engine.configure(setup.engineArgs(hw.limits.tier));
}

function registerIpc() {
  handle("state:get", async () => {
    hw = hw || (await hardware.probe());
    return {
      version: app.getVersion(), hardware: hw, setup: setup.state(hw.limits.tier),
      presets: { quality: params.QUALITY, sizes: params.SIZES, styles: params.STYLES, defaults: params.DEFAULTS, steps: { min: params.STEPS_MIN, max: params.STEPS_MAX } },
      settings: getSettings(), outputDir: outputDir(), root: paths.root,
    };
  });
  handle("hardware:refresh", async () => { hw = await hardware.probe(); return hw; });

  handle("setup:start", async (opts) => {
    if (setup.isRunning()) return;
    if (generating) throw err("busy", "Wait for the current image to finish.");
    await engine.stop();   // engine and model files may be replaced
    setupAbort = new AbortController();
    // Runs in the background; progress arrives as events.
    setup.run({ emit: (e) => send("setup:event", e), signal: setupAbort.signal, repair: !!(opts && opts.repair) })
      .then(() => { hw = null; }, () => {});
  });
  handle("setup:cancel", async () => { setupAbort?.abort(); });

  handle("engine:warmup", async () => {
    hw = hw || (await hardware.probe());
    if (!setup.state(hw.limits.tier).ready || generating || setup.isRunning()) return;
    send("engine:status", { status: "loading" });
    try {
      await ensureEngineConfigured();
      await engine.load();
      send("engine:status", { status: "ready" });
      void safety.warm();
    } catch (e) {
      send("engine:status", { status: "error", code: e.code, message: e.message });
      throw e;
    }
  });

  handle("gen:start", async (input) => {
    if (generating) throw err("busy", "An image is already being generated.");
    if (setup.isRunning()) throw err("busy", "Setup is still running.");
    hw = hw || (await hardware.probe());
    if (!hw.ok) throw err(hw.status, hw.detail);
    if (!setup.state(hw.limits.tier).ready) throw err("not_ready", "Finish setup before generating images.");
    const { engine: request, record } = params.build(input, hw.limits);
    if (request.seed === null) request.seed = crypto.randomInt(0, 2 ** 32);
    generating = true;
    try {
      await ensureEngineConfigured();
      const tier = setup.tierInfo(hw.limits.tier);
      const vramBefore = await hardware.vramUsed();   // memory held by all programs before this image
      const done = await engine.generate(request, { vaeTiling: !!tier?.vaeTiling, onEvent: (e) => send("gen:event", e) });
      const vramAfter = await hardware.vramUsed();
      const st = stageTimes(engine.jobOutput);
      const f = (v) => (v === null || v === undefined ? "?" : `${v}s`);
      log.info(`image: ${request.width}x${request.height} ${request.steps} steps · pack ${hw.limits.tierLabel} · total ${f(Math.round(done.seconds * 10) / 10)} (prompt ${f(st.prompt)}, sampling ${f(st.sampling)}, decode ${f(st.decode)}) · GPU memory in use ${vramBefore ?? "?"} MiB before, ${vramAfter ?? "?"} MiB after`);
      send("gen:event", { event: "stage", stage: "checking" });
      const verdict = await safety.check(done.png, { prompt: request.prompt });
      if (verdict.flagged) throw err("filtered", "The safety filter blocked this image. Try rewording your prompt.");
      const image = png.addText(done.png, { Software: `OwnGen ${app.getVersion()}`, prompt: request.prompt, seed: request.seed, steps: request.steps, model: "Z-Image-Turbo" });
      await fsp.mkdir(outputDir(), { recursive: true });
      const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
      const file = path.join(outputDir(), `OwnGen-${stamp}-${crypto.randomBytes(2).toString("hex")}.png`);
      await fsp.writeFile(file + ".part", image);
      await fsp.rename(file + ".part", file);
      const item = await history.add({ ...record, file, seed: request.seed, seconds: done.seconds, width: request.width, height: request.height, model: "z-image-turbo" });
      return { item: { ...item, missing: false }, src: `data:image/png;base64,${image.toString("base64")}` };
    } finally {
      generating = false;
    }
  });
  handle("gen:cancel", async () => { engine.cancel(); });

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
  const LINKS = { modelLicense: "https://huggingface.co/Tongyi-MAI/Z-Image-Turbo",
    // Microsoft's permanent link to the latest Visual C++ Redistributable for x64.
    vcRedist: "https://aka.ms/vs/17/release/vc_redist.x64.exe" };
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
  setup = createSetup({ paths, hardware, log });
  const keyDir = path.join(data, "run");
  engine = FAKE
    ? new Engine({ exe: process.execPath, prefixArgs: [path.join(__dirname, "tests", "fixtures", "fake-sd-server.cjs")], cwd: paths.root, env: { ELECTRON_RUN_AS_NODE: "1" }, log, keyDir })
    : new Engine({ exe: paths.server, cwd: path.dirname(paths.server), log, keyDir });
  safety = FAKE ? safetyLib.createFake() : safetyLib.create({ modelPath: setup.safetyModel(), threshold: setup.safetyThreshold(), log });
  registerIpc();
  createWindow();
});

app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => { setupAbort?.abort(); engine?.stop(); });
