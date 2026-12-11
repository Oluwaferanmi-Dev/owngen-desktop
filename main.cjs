const { app, BrowserWindow, ipcMain, shell, dialog, clipboard, nativeImage, Menu, net, safeStorage } = require("electron");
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
const avi = require("./lib/avi.cjs");
const encoderLib = require("./lib/encoder.cjs");
const { License } = require("./lib/license.cjs");

if (!app.requestSingleInstanceLock()) app.quit();

const paths = layout();
let win = null;
let hw = null;            // last hardware assessment
let setupAbort = null;
let videoAbort = null;
let generating = false;
let history, settingsFile, engine, setup, safety, dataDir, encode, license, licenseReady;
const FAKE = process.env.OWNGEN_FAKE_ENGINE === "1";
// Same module, but every assessment honours the hidden test switches (owngen-pack.txt / OWNGEN_PACK,
// owngen-video.txt / OWNGEN_VIDEO).
const hardware = { ...hardwareLib, probe: () => hardwareLib.probe({ pack: hardwareLib.packOverride(paths.root), video: hardwareLib.videoOverride(paths.root) }) };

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

// One line per finished image or clip, kept in the log: stage timings and GPU memory use.
// Reads the whole log (and the previous one): engine start-ups write many lines between images.
function recentImages() {
  return log.all().split("\n").filter((l) => / INFO (image|video): /.test(l)).slice(-12).map((l) => l.replace(/ INFO (image|video): /, (_m, k) => (k === "video" ? " video " : " "))).join("\n");
}

// Frames checked by the content filter: `count` frames spread evenly from the first to the last.
function sampleFrames(total, count = 7) {
  if (total <= count) return [...Array(total).keys()];
  return [...new Set(Array.from({ length: count }, (_, i) => Math.round((i * (total - 1)) / (count - 1))))];
}

const timeStamp = () => new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
async function writeAtomic(file, data) {
  await fsp.writeFile(file + ".part", data);
  await fsp.rename(file + ".part", file);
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
    `Video ${JSON.stringify({ ...hwNow.video, ...setup.videoState() })}`,
    `License ${license.diagnostics()}`,
    `Engine ${JSON.stringify(engine.info)} · busy ${engine.busy}`,
    `Engine last error ${JSON.stringify(engine.lastError)}`,
    "--- engine output (last lines) ---", engine.tail.split(/\r?\n/).filter((l) => l.trim() && !/\|\s*\d+\/\d+/.test(l)).slice(-25).join("\n"),
    "--- recent images and clips (newest last) ---", recentImages() || "none yet",
    "--- log ---", log.tail(300).split("\n").filter((l) => !/ INFO engine: \[I\] (loading|get_sigmas)/.test(l)).slice(-60).join("\n"),
  ];
  return lines.join("\n");
}

const err = (code, message) => Object.assign(new Error(message), { code });
// Downloads and generation need an activated license (when this build requires one).
const needLicense = () => { if (!license.allowed) throw err("not_activated", "Activate OwnGen first."); };

// license-config.json ships with the app. Development runs (not the packaged app) may point at another one.
function licenseConfig() {
  const file = (!app.isPackaged && process.env.OWNGEN_LICENSE_CONFIG) || path.join(__dirname, "license-config.json");
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { log.warn(`license: cannot read ${path.basename(file)} (${e.message})`); return { required: true }; }
}

// Rechecks the license when it is due (about weekly, only when online). If this PC lost it, the window shows
// the activation screen again; a running image or download is allowed to finish.
async function checkLicense() {
  await licenseReady;
  if (!(await license.recheck())) return;
  if (!generating && !setup.isRunning()) await engine.stop().catch(() => {});   // frees the GPU; a running image may finish
  send("license:changed", license.view());
}

async function ensureEngineConfigured() {
  hw = hw || (await hardware.probe());
  await engine.configure(setup.engineArgs(hw.limits.tier));
}

// What the renderer needs to know about video on this PC.
function videoInfo() {
  const v = hw?.video || { ok: false, forced: false, reason: null };
  return { ...v, ...setup.videoState(), model: setup.videoRecipe()?.name || null };
}

function registerIpc() {
  handle("state:get", async () => {
    await licenseReady;
    hw = hw || (await hardware.probe());
    return {
      version: app.getVersion(), hardware: hw, setup: setup.state(hw.limits.tier),
      presets: { quality: params.QUALITY, sizes: params.SIZES, styles: params.STYLES, defaults: { ...params.DEFAULTS, ...params.VIDEO_DEFAULTS, mode: "image" },
        steps: { min: params.STEPS_MIN, max: params.STEPS_MAX }, video: { sizes: params.VIDEO_SIZES, lengths: params.VIDEO_LENGTHS, fps: params.VIDEO_FPS } },
      video: videoInfo(), license: license.view(), settings: getSettings(), outputDir: outputDir(), root: paths.root,
    };
  });

  handle("license:activate", async (key) => {
    await licenseReady;
    return license.activate(key);
  });
  handle("license:deactivate", async () => {
    if (generating || setup.isRunning() || setup.isVideoRunning()) throw err("busy", "Wait until OwnGen is not busy, then deactivate.");
    const view = await license.deactivate();
    await engine.stop();
    return view;
  });
  handle("hardware:refresh", async () => { hw = await hardware.probe(); return hw; });

  handle("setup:start", async (opts) => {
    needLicense();
    if (setup.isRunning()) return;
    if (generating) throw err("busy", "Wait for the current image to finish.");
    if (setup.isVideoRunning()) throw err("busy", "Wait for the video pack download to finish.");
    await engine.stop();   // engine and model files may be replaced
    setupAbort = new AbortController();
    // Runs in the background; progress arrives as events.
    setup.run({ emit: (e) => send("setup:event", e), signal: setupAbort.signal, repair: !!(opts && opts.repair) })
      .then(() => { hw = null; }, () => {});
  });
  handle("setup:cancel", async () => { setupAbort?.abort(); });

  handle("engine:warmup", async () => {
    hw = hw || (await hardware.probe());
    if (!license.allowed || !setup.state(hw.limits.tier).ready || generating || setup.isRunning()) return;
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
    needLicense();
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
      const st = stageTimes(engine.jobTimes);
      const f = (v) => (v === null || v === undefined ? "?" : `${v}s`);
      log.info(`image: ${request.width}x${request.height} ${request.steps} steps · pack ${hw.limits.tierLabel} · total ${f(Math.round(done.seconds * 10) / 10)} (prompt ${f(st.prompt)}, sampling ${f(st.sampling)}, decode ${f(st.decode)}) · GPU memory in use ${vramBefore ?? "?"} MiB before, ${vramAfter ?? "?"} MiB after`);
      send("gen:event", { event: "stage", stage: "checking" });
      const verdict = await safety.check(done.png, { prompt: request.prompt });
      if (verdict.flagged) throw err("filtered", "The safety filter blocked this image. Try rewording your prompt.");
      const image = png.addText(done.png, { Software: `OwnGen ${app.getVersion()}`, prompt: request.prompt, seed: request.seed, steps: request.steps, model: "Z-Image-Turbo" });
      await fsp.mkdir(outputDir(), { recursive: true });
      const file = path.join(outputDir(), `OwnGen-${timeStamp()}-${crypto.randomBytes(2).toString("hex")}.png`);
      await writeAtomic(file, image);
      const item = await history.add({ ...record, file, seed: request.seed, seconds: done.seconds, width: request.width, height: request.height, model: "z-image-turbo" });
      return { item: { ...item, missing: false }, src: `data:image/png;base64,${image.toString("base64")}` };
    } finally {
      generating = false;
    }
  });
  handle("gen:cancel", async () => { engine.cancel(); });

  // Video pack: an optional download, started from Create → Video.
  handle("video:install", async () => {
    needLicense();
    if (setup.isVideoRunning()) return;
    if (setup.isRunning()) throw err("busy", "Wait for setup to finish.");
    hw = hw || (await hardware.probe());
    if (!hw.video.ok) throw err("video_unavailable", hw.video.reason || "Video is not available on this PC.");
    videoAbort = new AbortController();
    setup.installVideo({ emit: (e) => send("video:event", e), signal: videoAbort.signal }).catch(() => {});
  });
  handle("video:cancel", async () => { videoAbort?.abort(); });
  handle("video:remove", async () => {
    if (generating || setup.isVideoRunning() || setup.isRunning()) throw err("busy", "Wait until OwnGen is not busy.");
    await engine.stop();   // the engine may hold the video files open
    for (const f of setup.videoFiles()) {
      const file = path.join(paths.models, f.path);
      await fsp.rm(file, { force: true });
      await fsp.rm(file + ".part", { force: true });
    }
    log.info("video pack: removed by the user");
    return videoInfo();
  });

  // Makes one clip: engine (AVI of JPEG frames) → content filter on sampled frames → MP4 → History.
  handle("video:start", async (input) => {
    needLicense();
    if (generating) throw err("busy", "Something is already being generated.");
    if (setup.isRunning() || setup.isVideoRunning()) throw err("busy", "Wait for the download to finish.");
    hw = hw || (await hardware.probe());
    if (!hw.ok) throw err(hw.status, hw.detail);
    if (!setup.state(hw.limits.tier).engine) throw err("not_ready", "Finish setup before making videos.");
    if (!setup.videoState().installed) throw err("video_not_installed", "Download the video pack first.");
    const { engine: request, record } = params.buildVideo(input, hw.video);
    if (request.seed === null) request.seed = crypto.randomInt(0, 2 ** 32);
    const recipe = setup.videoRecipe();
    const t0 = Date.now();
    generating = true;
    try {
      await engine.configure(setup.videoArgs());     // restarts the engine with the video model (frees the image model)
      const vramBefore = await hardware.vramUsed();
      const done = await engine.generateVideo(request, { recipe, onEvent: (e) => send("gen:event", e) });
      const vramAfter = await hardware.vramUsed();
      const st = stageTimes(engine.jobTimes);
      let clip;
      try { clip = avi.parse(done.avi); } catch { throw err("generation_failed", "The video engine returned a damaged clip. Try again."); }
      if (!clip.frames.length) throw err("generation_failed", "The video engine returned an empty clip. Try again.");
      send("gen:event", { event: "stage", stage: "checking" });
      for (const i of sampleFrames(clip.frames.length)) {
        const frame = nativeImage.createFromBuffer(clip.frames[i]);
        if (frame.isEmpty()) throw err("generation_failed", "The video engine returned a damaged frame. Try again.");
        const verdict = await safety.check(frame.toPNG(), { prompt: request.prompt });
        if (verdict.flagged) throw err("filtered", "The safety filter blocked this clip. Try rewording your prompt.");
      }
      send("gen:event", { event: "stage", stage: "saving" });
      const enc = await encode(clip.frames, { width: request.width, height: request.height, fps: done.fps });
      await fsp.mkdir(outputDir(), { recursive: true });
      const name = `OwnGen-${timeStamp()}-${crypto.randomBytes(2).toString("hex")}`;
      const file = path.join(outputDir(), `${name}.mp4`);
      await writeAtomic(file, enc.mp4);
      const poster = path.join(dataDir, "posters", `${name}.jpg`);
      await fsp.mkdir(path.dirname(poster), { recursive: true });
      await fsp.writeFile(poster, clip.frames[Math.floor(clip.frames.length / 2)]);
      const seconds = (Date.now() - t0) / 1000;
      const f = (v) => (v === null || v === undefined ? "?" : `${v}s`);
      log.info(`video: ${request.width}x${request.height} ${clip.frames.length} frames · total ${f(Math.round(seconds * 10) / 10)} (engine ${f(Math.round(done.seconds * 10) / 10)}: prompt ${f(st.prompt)}, sampling ${f(st.sampling)}, decode ${f(st.decode)}; MP4 ${enc.ms} ms, ${enc.encoder}) · GPU memory in use ${vramBefore ?? "?"} MiB before, ${vramAfter ?? "?"} MiB after`);
      const item = await history.add({ ...record, kind: "video", file, poster, seed: request.seed, steps: recipe.steps, seconds,
        width: request.width, height: request.height, frames: clip.frames.length, fps: done.fps, model: "wan2.2-ti2v-5b-fastwan" });
      return { item: { ...item, missing: false }, src: `data:video/mp4;base64,${enc.mp4.toString("base64")}` };
    } finally {
      generating = false;
    }
  });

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
    videoModelLicense: "https://huggingface.co/FastVideo/FastWan2.2-TI2V-5B-FullAttn-Diffusers",
    gumroadLibrary: "https://gumroad.com/library",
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
  encode = encoderLib.create({ BrowserWindow, ipcMain, dir: __dirname, log });
  license = new License({
    config: licenseConfig(), file: path.join(data, "license.json"), deviceFile: path.join(data, "device-id"),
    fetch: (url, opts) => net.fetch(url, opts), log, appVersion: app.getVersion(),
    protect: { available: safeStorage.isEncryptionAvailable(), encrypt: (t) => safeStorage.encryptString(t).toString("base64"),
      decrypt: (b) => safeStorage.decryptString(Buffer.from(b, "base64")) },
    deviceOverride: (!app.isPackaged && process.env.OWNGEN_DEVICE_ID) || null,
  });
  licenseReady = license.load().then((v) => log.info(`license: ${license.diagnostics()}`), (e) => log.warn(`license: could not load (${e.message})`));
  if (process.env.OWNGEN_SELFTEST === "encoder" && process.env.OWNGEN_SELFTEST_OUT) {
    require("./lib/selftest.cjs").run({ app, BrowserWindow, nativeImage, encode, out: process.env.OWNGEN_SELFTEST_OUT });
    return;
  }
  registerIpc();
  createWindow();
  setTimeout(() => void checkLicense(), (!app.isPackaged && Number(process.env.OWNGEN_LICENSE_CHECK_DELAY_MS)) || 15000);
  setInterval(() => void checkLicense(), 6 * 3600 * 1000).unref();
});

app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
// The self-test has no main window; its hidden windows closing must not end it early.
app.on("window-all-closed", () => { if (process.env.OWNGEN_SELFTEST !== "encoder") app.quit(); });
app.on("before-quit", () => { setupAbort?.abort(); videoAbort?.abort(); engine?.stop(); });
