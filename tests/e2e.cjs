// End-to-end UI test against the real Electron app, using the fake engine (no GPU needed).
//   ELECTRON=/path/to/electron NODE_PATH=/path/with/playwright xvfb-run -a node tests/e2e.cjs [screenshot-dir]
const { _electron: electron } = require("playwright");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");

const { makeZip } = require("./helpers/zip.cjs");
const png = require("../lib/png.cjs");
const licenseHarness = require("./fixtures/license-harness.cjs");

const ELECTRON = process.env.ELECTRON;
const SHOTS = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "og-shots-"));
fs.mkdirSync(SHOTS, { recursive: true });
const APP = path.join(__dirname, "..");
const GPU = (vramMb, extra = {}) => JSON.stringify([{ name: "NVIDIA GeForce RTX 3050 Laptop GPU", vramMb, driver: "610.91", capability: 8.6, ...extra }]);
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

// Small stand-ins for the engine archives and model files, served by a local HTTP server.
const archives = {
  "engine.zip": makeZip({ "sd-server.exe": crypto.randomBytes(300_000), "ggml-cuda.dll": crypto.randomBytes(900_000) }),
  "cudart.zip": makeZip({ "cudart64_12.dll": crypto.randomBytes(400_000) }),
};
const blobs = { d3: crypto.randomBytes(1_500_000), d6: crypto.randomBytes(1_600_000), l4: crypto.randomBytes(900_000), l6: crypto.randomBytes(950_000),
  vae: crypto.randomBytes(200_000), nsfw: crypto.randomBytes(100_000),
  wan: crypto.randomBytes(1_200_000), lora: crypto.randomBytes(300_000), umt5: crypto.randomBytes(900_000), tae: crypto.randomBytes(50_000),
  esr: crypto.randomBytes(700_000), anime: crypto.randomBytes(500_000) };
const VIDEO_KEYS = ["wan", "lora", "umt5", "tae"];
function manifestFor(base) {
  const f = (key, name) => ({ path: name, url: `${base}m/${key}`, size: blobs[key].length, sha256: sha(blobs[key]), license: "Apache-2.0" });
  return {
    version: 1,
    engine: { release: "e2e-1", commit: "abc", exe: "sd-server.exe", installedBytes: 2_000_000,
      archives: Object.keys(archives).map((n) => ({ name: n, url: `${base}a/${n}`, size: archives[n].length, sha256: sha(archives[n]) })) },
    files: { d3: f("d3", "z-q3.gguf"), d6: f("d6", "z-q6.gguf"), l4: f("l4", "qwen-q4.gguf"), l6: f("l6", "qwen-q6.gguf"), vae: f("vae", "ae.safetensors"), nsfw: f("nsfw", "nsfw.onnx"),
      wan: f("wan", "video/wan.gguf"), lora: f("lora", "video/lora/fastwan.safetensors"), umt5: f("umt5", "video/umt5.gguf"), tae: f("tae", "video/taew2_2.safetensors"),
      esr: f("esr", "upscale/esrgan.pth"), anime: f("anime", "lora/anime.safetensors") },
    upscale: { name: "Test enlarger", file: "esr", factor: 4, tile: 128 },
    styles: { animelora: { label: "Anime (detailed)", file: "anime", trigger: "Anime, AnimedREDAF", multiplier: 1 } },
    video: { name: "Wan test", diffusion: "wan", t5: "umt5", tae: "tae", lora: "lora", steps: 3, sampler: "lcm", sigmas: [1, 0.757, 0.522, 0], fps: 16 },
    tiers: { low: { diffusion: "d3", llm: "l4", vae: "vae", vaeTiling: true }, medium: { diffusion: "d3", llm: "l4", vae: "vae" },
      standard: { diffusion: "d6", llm: "l6", vae: "vae" }, high: { diffusion: "d6", llm: "l6", vae: "vae" } },
    safety: "nsfw",
  };
}
async function fileServer({ chunk = 150_000, everyMs = 40 } = {}) {
  const server = http.createServer((req, res) => {
    const [, kind, name] = req.url.split("/");
    const b = kind === "a" ? archives[name] : blobs[name];
    if (!b) { res.statusCode = 404; return res.end(); }
    res.writeHead(200); let i = 0;
    const t = setInterval(() => { if (i >= b.length) { clearInterval(t); return res.end(); } res.write(b.subarray(i, i += chunk)); }, everyMs);
    res.on("close", () => clearInterval(t));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${server.address().port}/`, close: () => { server.closeAllConnections(); server.close(); } };
}

// Puts an installed engine and model pack in place, as setup would.
function install(root, m, tier) {
  const engine = path.join(root, "engine");
  fs.mkdirSync(engine, { recursive: true });
  fs.writeFileSync(path.join(engine, "sd-server.exe"), "fake");
  fs.writeFileSync(path.join(engine, ".owngen-engine.json"), JSON.stringify({ release: m.engine.release, files: [{ path: "sd-server.exe", size: 4 }] }));
  const t = m.tiers[tier];
  fs.mkdirSync(path.join(root, "models"), { recursive: true });
  for (const k of [t.diffusion, t.llm, t.vae, m.safety]) fs.writeFileSync(path.join(root, "models", m.files[k].path), blobs[k]);
}

// Puts the Video pack in place, as its download would.
function installVideo(root, m) {
  for (const k of VIDEO_KEYS) {
    fs.mkdirSync(path.dirname(path.join(root, "models", m.files[k].path)), { recursive: true });
    fs.writeFileSync(path.join(root, "models", m.files[k].path), blobs[k]);
  }
}

// Puts the enlarger in place, as its download would.
function installEnlarger(root, m) {
  fs.mkdirSync(path.join(root, "models", "upscale"), { recursive: true });
  fs.writeFileSync(path.join(root, "models", m.files.esr.path), blobs.esr);
}
// A small picture to "choose" as the starting picture (the test run answers the file dialog with it).
function startingPicture(dir, w = 240, h = 320) {
  const rgb = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 3; rgb[i] = x % 256; rgb[i + 1] = y % 256; rgb[i + 2] = 120; }
  const file = path.join(dir, "my-photo.png");
  fs.writeFileSync(file, png.encode(w, h, rgb));
  return file;
}

async function launch({ gpus = GPU(4096), tier = "low", ready = true, video = false, enlarger = false, base = "http://127.0.0.1:1/", size = { width: 1180, height: 780 }, env = {}, home: reuseHome, root: reuseRoot } = {}) {
  const home = reuseHome || fs.mkdtempSync(path.join(os.tmpdir(), "og-home-"));
  const root = reuseRoot || fs.mkdtempSync(path.join(os.tmpdir(), "og-root-"));
  const manifest = path.join(root, "manifest.json");
  if (!reuseRoot) {
    const m = manifestFor(base);
    fs.writeFileSync(manifest, JSON.stringify(m));
    if (ready) install(root, m, tier);
    if (video) installVideo(root, m);
    if (enlarger) installEnlarger(root, m);
  }
  const app = await electron.launch({
    executablePath: ELECTRON, args: ["--no-sandbox", "--disable-gpu", APP],
    env: { ...process.env, HOME: home, OWNGEN_ROOT: root, OWNGEN_ENGINE_MANIFEST: manifest, OWNGEN_USER_DATA: path.join(home, "data"),
      OWNGEN_TEST: "1", OWNGEN_TEST_GPUS: gpus, OWNGEN_FAKE_ENGINE: "1", OWNGEN_LOG_STDERR: "", ...env },
  });
  const page = await app.firstWindow();
  await page.setViewportSize(size);
  const problems = [];
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(String(e)));
  return { app, page, home, root, problems };
}
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, name + ".png") });
const noProblems = (problems) => assert.deepEqual(problems.filter((p) => !/Autofill|GPU|dbus|gpu/i.test(p)), [], "no console errors or CSP violations");

const scenarios = {
  async "studio: generate, cancel, history, reuse"() {
    const { app, page, home, problems } = await launch({ env: { OWNGEN_FAKE_STEP_DELAY: "0.05" } });
    await page.getByRole("button", { name: "Generate" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Generate" }).isDisabled(), true, "disabled without a prompt");
    await page.getByText("Ready").waitFor({ timeout: 20000 });
    await shot(page, "01-studio-empty");
    // 4 GB GPU (Lite pack): starts on Detailed
    assert.equal(await page.getByRole("radio", { name: "Detailed", exact: true }).getAttribute("aria-checked"), "true");
    await page.getByText(/^12 steps/).waitFor();
    // 4 GB GPU: only the smaller sizes are offered
    assert.equal(await page.getByRole("radio", { name: /1024×1024/ }).count(), 0);
    assert.equal(await page.getByRole("radio", { name: /768×768/ }).getAttribute("aria-checked"), "true");
    // the old engine's controls are gone
    assert.equal(await page.locator("#negative").count(), 0);
    assert.equal(await page.getByText("Prompt strength").count(), 0);
    // Image is the starting mode; Video is next to it
    assert.equal(await page.getByRole("radio", { name: "Image" }).getAttribute("aria-checked"), "true");
    assert.equal(await page.getByRole("radio", { name: "Video" }).count(), 1);

    await page.locator("#prompt").fill("Warm evening light on a Lagos street");
    await page.getByRole("radio", { name: "Photo" }).click();
    await page.getByRole("radio", { name: "Quick" }).click();
    await page.getByText("5 steps").waitFor();
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByRole("progressbar", { name: "Generation progress" }).waitFor();
    await page.getByText(/Loading the model|Step \d of 5|Reading your prompt/).first().waitFor();
    await shot(page, "02-generating");
    await page.getByRole("img", { name: "Warm evening light on a Lagos street" }).waitFor({ timeout: 20000 });
    await shot(page, "03-result");
    const pics = path.join(home, "Pictures", "OwnGen");
    const saved = fs.readdirSync(pics).filter((f) => f.endsWith(".png"));
    assert.equal(saved.length, 1, "image saved to Pictures/OwnGen");
    const meta = png.readText(fs.readFileSync(path.join(pics, saved[0])));
    assert.match(meta.prompt, /^Warm evening light on a Lagos street, realistic photograph/);
    assert.equal(meta.steps, "5");
    assert.equal(png.decode(fs.readFileSync(path.join(pics, saved[0]))).width, 768);

    // cancel mid-way
    await page.locator("#prompt").fill("A second image to cancel");
    await page.locator("#prompt").press("Control+Enter");
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByText("Generation cancelled").waitFor();
    assert.equal(fs.readdirSync(pics).filter((f) => f.endsWith(".png")).length, 1, "cancelled image not saved");

    // advanced controls
    await page.locator("summary", { hasText: "Advanced" }).click();
    await page.locator("#seed").fill("1234");
    await page.getByRole("radio", { name: /640×896/ }).click();
    await shot(page, "04-advanced");
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByRole("img", { name: "A second image to cancel" }).waitFor({ timeout: 20000 });
    await page.getByText(/640×896 · seed 1234/).waitFor();

    // history
    await page.getByRole("button", { name: /History/ }).click();
    await page.getByRole("button", { name: /Open image: A second image/ }).click();
    await page.getByRole("complementary", { name: "Image details" }).waitFor();
    await page.getByText("Z-Image-Turbo").first().waitFor();
    await shot(page, "05-history");
    await page.getByRole("button", { name: "Use these settings" }).click();
    assert.equal(await page.locator("#prompt").inputValue(), "A second image to cancel");
    assert.equal(await page.locator("#seed").inputValue(), "1234");
    assert.equal(await page.getByRole("radio", { name: /640×896/ }).getAttribute("aria-checked"), "true");

    // remove from history keeps the file
    await page.getByRole("button", { name: /History/ }).click();
    await page.getByRole("button", { name: /Open image: A second image/ }).click();
    await page.getByRole("button", { name: "Remove from history" }).click();
    await page.getByText("Removed from history").waitFor();
    assert.equal(fs.readdirSync(pics).filter((f) => f.endsWith(".png")).length, 2, "file kept");
    await page.close().catch(() => {});
    noProblems(problems);
    await app.close();
  },

  async "video: a 4 GB card is told video needs 6 GB, and images still work"() {
    const { app, page, root, problems } = await launch();
    await page.getByText("Ready").waitFor({ timeout: 20000 });
    await page.getByRole("radio", { name: "Video" }).click();
    await page.getByText("Video isn’t available on this PC").waitFor();
    await page.getByText(/6 GB of memory or more\. Yours has 4 GB/).waitFor();
    assert.equal(await page.getByRole("button", { name: /Download video pack/ }).count(), 0);
    await page.locator("#prompt").fill("A fox in the snow");
    assert.equal(await page.getByRole("button", { name: "Generate video" }).isDisabled(), true);
    await shot(page, "20-video-4gb");
    await page.getByRole("button", { name: "Make images instead" }).click();
    assert.equal(await page.getByRole("radio", { name: "Image" }).getAttribute("aria-checked"), "true");
    assert.equal(fs.existsSync(path.join(root, "models", "video")), false);
    noProblems(problems);
    await app.close();
  },

  async "video: download the pack, make a clip, save it as MP4, find it in History"() {
    const files = await fileServer({ chunk: 400_000, everyMs: 30 });
    const { app, page, home, root, problems } = await launch({ gpus: GPU(8192), tier: "standard", base: files.base, env: { OWNGEN_FAKE_STEP_DELAY: "0.05" } });
    try {
      await page.getByText("Ready").waitFor({ timeout: 20000 });
      await page.getByRole("radio", { name: "Video" }).click();
      await page.getByRole("button", { name: /Download video pack \(2 MB\)/ }).waitFor();
      await shot(page, "21-video-pack");
      await page.getByRole("button", { name: /Download video pack/ }).click();
      await page.getByRole("progressbar", { name: "Video pack download" }).waitFor();
      await page.getByText("Video pack ready").waitFor({ timeout: 30000 });
      await page.getByText("Your video will appear here").waitFor();
      for (const k of VIDEO_KEYS) assert.ok(fs.readFileSync(path.join(root, "models", JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8")).files[k].path)).equals(blobs[k]), k);

      await page.locator("#prompt").fill("A fox trotting through falling snow");
      await page.getByRole("radio", { name: /480×832/ }).click();
      await page.getByRole("button", { name: "Generate video" }).click();
      await page.getByText(/Starting the video engine|Loading the video model|Drawing the clip/).first().waitFor();
      await shot(page, "22-video-generating");
      const vid = page.locator("figure.result video");
      await vid.waitFor({ timeout: 60000 });
      await page.waitForFunction(() => { const v = document.querySelector("figure.result video"); return v && v.readyState >= 2; }, null, { timeout: 20000 });
      const dims = await vid.evaluate((v) => ({ w: v.videoWidth, h: v.videoHeight, d: v.duration }));
      assert.deepEqual([dims.w, dims.h], [480, 832], "the MP4 decodes at the chosen size");
      assert.ok(Math.abs(dims.d - 33 / 16) < 0.1, `2-second clip (${dims.d})`);
      await page.getByText(/480×832 · 2\.1 s clip · seed \d+/).waitFor();
      await shot(page, "23-video-result");
      const pics = path.join(home, "Pictures", "OwnGen");
      const mp4s = fs.readdirSync(pics).filter((f) => f.endsWith(".mp4"));
      assert.equal(mp4s.length, 1, "clip saved to Pictures/OwnGen");
      assert.equal(fs.readFileSync(path.join(pics, mp4s[0])).toString("latin1", 4, 8), "ftyp");

      // History: a video tile with its length, details, and "Use these settings"
      await page.getByRole("button", { name: /History/ }).click();
      await page.getByRole("button", { name: /Open image: A fox trotting/ }).click();
      await page.locator(".tile-badge", { hasText: "2s" }).waitFor();
      await page.locator(".detail-img video").waitFor();
      await page.getByText("Wan 2.2 5B (FastWan)").waitFor();
      await page.getByText(/Video · 2\.1 s, 33 frames/).waitFor();
      await shot(page, "24-video-history");
      await page.getByRole("button", { name: "Use these settings" }).click();
      assert.equal(await page.getByRole("radio", { name: "Video" }).getAttribute("aria-checked"), "true");
      assert.equal(await page.getByRole("radio", { name: /480×832/ }).getAttribute("aria-checked"), "true");

      // back to images: the engine is restarted with the image model
      await page.getByRole("radio", { name: "Image" }).click();
      await page.locator("#prompt").fill("A still life after the clip");
      await page.getByRole("button", { name: "Generate", exact: true }).click();
      await page.getByRole("img", { name: "A still life after the clip" }).waitFor({ timeout: 20000 });

      // the safety filter blocks a clip and nothing is saved
      await page.getByRole("radio", { name: "Video" }).click();
      await page.locator("#prompt").fill("__filtered__ clip");
      await page.getByRole("button", { name: "Generate video" }).click();
      await page.getByText("The safety filter blocked this clip. Try rewording your prompt.").waitFor({ timeout: 60000 });
      assert.equal(fs.readdirSync(pics).filter((f) => f.endsWith(".mp4")).length, 1, "blocked clip not saved");

      // diagnostics list the clip
      await page.getByRole("button", { name: "Settings" }).click();
      await page.getByText(/installed, 0\.0 GB/).waitFor();
      await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Copy diagnostics" }).click();
      await page.getByText("Diagnostics copied").waitFor();
      const diag = await app.evaluate(async ({ clipboard }) => clipboard.readText());
      assert.match(diag, /video 480x832 33 frames · total [\d.]+s \(engine [\d.]+s: prompt 7\.39s, sampling 31\.32s, decode 3\.64s; MP4 \d+ ms, (software|hardware)\)/);
      assert.match(diag, /^Video \{"ok":true/m);
      assert.doesNotMatch(diag, /fox trotting/, "prompts never appear in diagnostics");
      noProblems(problems);
    } finally {
      await app.close();
      files.close();
    }
  },

  async "video: the test switch allows the pack on a 4 GB card, and the pack can be removed"() {
    const { app, page, root } = await launch({ video: true, env: { OWNGEN_VIDEO: "1" } });
    await page.getByText("Ready").waitFor({ timeout: 20000 });
    await page.getByRole("radio", { name: "Video" }).click();
    await page.getByText("Your video will appear here").waitFor();
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Remove video pack" }).click();
    await page.getByRole("button", { name: /Delete 0\.0 GB of video files/ }).click();
    await page.getByText(/not downloaded/).waitFor();
    assert.equal(fs.existsSync(path.join(root, "models", "video", "wan.gguf")), false);
    await app.close();
  },

  async "license: activate on one PC, move the key to another, work offline, a refund ends it"() {
    const KEY = "1A2B3C4D-5E6F7A8B-9C0D1E2F-3A4B5C6D";
    const lic = await licenseHarness.start({ keys: { [KEY]: {} } });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-lic-"));
    const config = (name, extra) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify({ required: true, server: lic.url, publicKeys: lic.publicKeys, recheckDays: 7, ...extra })); return f; };
    const online = config("online.json"), offline = config("offline.json", { server: "http://127.0.0.1:9" }), due = config("due.json", { recheckDays: 0 });
    const pc = (device, file = online, more = {}) => ({ env: { OWNGEN_LICENSE_CONFIG: file, OWNGEN_DEVICE_ID: device, OWNGEN_LICENSE_CHECK_DELAY_MS: "300" }, ...more });
    try {
      // PC A: installed, not activated → the activation screen comes first, nothing else.
      const a = await launch(pc("pc-a"));
      await a.page.getByRole("heading", { name: "Activate OwnGen" }).waitFor();
      assert.equal(await a.page.getByRole("button", { name: "Generate" }).count(), 0);
      assert.equal(await a.page.getByRole("button", { name: "Activate" }).isDisabled(), true);
      // Not only hidden: the app refuses downloads and generation until it is activated.
      for (const call of ["startSetup", "generate"]) {
        const r = await a.page.evaluate((c) => window.owngen[c]({ prompt: "x", quality: "quick", size: "square", style: "none", seed: 1 }), call);
        assert.equal(r.code, "not_activated", call);
      }
      assert.equal((await a.page.evaluate(() => window.owngen.video.install())).code, "not_activated");
      await a.page.getByLabel("License key").fill("1234");
      await a.page.getByRole("button", { name: "Activate" }).click();
      await a.page.getByText(/doesn’t look like a license key/).waitFor();
      await a.page.getByLabel("License key").fill("FFFFFFFF-FFFFFFFF-FFFFFFFF-FFFFFFFF");
      await a.page.getByRole("button", { name: "Activate" }).click();
      await a.page.getByText(/wasn’t found/).waitFor();
      await a.page.getByLabel("License key").fill(KEY.toLowerCase());
      await shot(a.page, "30-activate");
      await a.page.getByRole("button", { name: "Activate" }).click();
      await a.page.getByText("Ready").waitFor({ timeout: 20000 });
      noProblems(a.problems);

      // PC B: the key is in use on A.
      const b = await launch(pc("pc-b"));
      await b.page.getByLabel("License key").fill(KEY);
      await b.page.getByRole("button", { name: "Activate" }).click();
      await b.page.getByText(/already active on another PC/).waitFor();
      await shot(b.page, "31-activate-in-use");

      // A: Settings → Deactivate this PC → back to the activation screen. B can now activate.
      await a.page.getByRole("button", { name: "Settings" }).click();
      await a.page.getByText(`key ending ${KEY.slice(-4)}`).waitFor();
      await shot(a.page, "32-settings-license");
      await a.page.getByRole("button", { name: "Deactivate this PC" }).click();
      await a.page.getByRole("button", { name: /Deactivate — OwnGen stops working here/ }).click();
      await a.page.getByRole("heading", { name: "Activate OwnGen" }).waitFor();
      assert.equal(await a.page.locator(".gpu-chip").getByText("Ready").count(), 0, "the engine is stopped");
      assert.equal(fs.readFileSync(path.join(a.home, "data", "license.json"), "utf8").includes(KEY), false);
      await a.app.close();
      await b.page.getByRole("button", { name: "Activate" }).click();
      await b.page.getByText("Ready").waitFor({ timeout: 20000 });
      await b.app.close();

      // B again with the license service unreachable: still works.
      const b2 = await launch(pc("pc-b", offline, { home: b.home, root: b.root }));
      await b2.page.getByText("Ready").waitFor({ timeout: 20000 });
      await b2.page.waitForTimeout(800);
      assert.equal(await b2.page.getByRole("heading", { name: "Activate OwnGen" }).count(), 0, "offline rechecks change nothing");
      await b2.app.close();

      // The purchase is refunded: the next recheck ends the license on B.
      lic.setKey(KEY, { refunded: true });
      const b3 = await launch(pc("pc-b", due, { home: b.home, root: b.root }));
      await b3.page.getByRole("heading", { name: "Activate OwnGen" }).waitFor({ timeout: 20000 });
      await b3.page.getByText(/refunded or disputed/).waitFor();
      assert.equal(await b3.page.locator(".gpu-chip").getByText("Ready").count(), 0, "the engine is stopped");
      await shot(b3.page, "33-activate-refunded");
      noProblems(b3.problems);
      await b3.app.close();
    } finally { await lic.close(); }
  },

  async "studio: 8 GB GPU gets full sizes and the Plus pack"() {
    const { app, page, problems } = await launch({ gpus: GPU(8192), tier: "standard" });
    await page.locator("#prompt").waitFor();
    for (const s of ["1024×1024", "832×1216", "1216×832", "1344×768"]) assert.equal(await page.getByRole("radio", { name: new RegExp(s) }).count(), 1, s);
    assert.equal(await page.getByRole("radio", { name: "Balanced" }).getAttribute("aria-checked"), "true", "bigger packs start on Balanced");
    await page.locator("#prompt").fill("A wide mountain landscape");
    await page.getByRole("radio", { name: /1344×768/ }).click();
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByRole("img", { name: "A wide mountain landscape" }).waitFor({ timeout: 20000 });
    await page.getByText(/1344×768/).first().waitFor();
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByText("Plus").waitFor();
    await shot(page, "13-settings");
    noProblems(problems);
    await app.close();
  },

  async "studio: persists settings across restarts"() {
    const first = await launch();
    await first.page.locator("#prompt").fill("persist me");
    await first.page.getByRole("radio", { name: "Anime", exact: true }).click();
    await first.page.getByRole("radio", { name: /1024×576/ }).click();
    await first.page.waitForTimeout(900);
    await first.app.close();
    const { app, page } = await launch({ home: first.home, root: first.root });
    await page.locator("#prompt").waitFor();
    assert.equal(await page.locator("#prompt").inputValue(), "persist me");
    assert.equal(await page.getByRole("radio", { name: "Anime", exact: true }).getAttribute("aria-checked"), "true");
    assert.equal(await page.getByRole("radio", { name: /1024×576/ }).getAttribute("aria-checked"), "true");
    await app.close();
  },

  async "studio: engine errors are explained"() {
    const { app, page } = await launch();
    await page.locator("#prompt").fill("__oom__ a huge scene");
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByRole("alert").waitFor();
    await page.getByText(/ran out of memory/).first().waitFor();
    await page.getByText(/Close other apps/).waitFor();
    await shot(page, "06-error-oom");
    await page.locator("#prompt").fill("__filtered__ x");
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByText(/safety filter blocked/).waitFor();
    await page.locator("#prompt").fill("__crash__ x");
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByText(/stopped unexpectedly/).waitFor({ timeout: 20000 });
    // the next image starts a fresh engine
    await page.locator("#prompt").fill("after the crash");
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByRole("img", { name: "after the crash" }).waitFor({ timeout: 20000 });
    await app.close();
  },

  async "history: items from the old engine still show"() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "og-home-"));
    const pics = path.join(home, "Pictures", "OwnGen");
    fs.mkdirSync(pics, { recursive: true });
    const old = path.join(pics, "OwnGen-old.png");
    fs.writeFileSync(old, png.encode(64, 64, crypto.randomBytes(64 * 64 * 3)));
    fs.mkdirSync(path.join(home, "data"), { recursive: true });
    fs.writeFileSync(path.join(home, "data", "history.json"), JSON.stringify([
      { id: "v1", kind: "video", file: path.join(pics, "gone.mp4"), thumb: null, prompt: "Old video clip", negative: "blurry", quality: "balanced", size: "small", style: "none", steps: 20, guidance: 7.5, seed: 5, seconds: 80, width: 384, height: 384, frames: 16, fps: 8, createdAt: "2026-12-01T10:00:00Z" },
      { id: "i1", file: old, thumb: null, prompt: "Old SD image", negative: "blurry", quality: "balanced", size: "large", style: "photo", steps: 25, guidance: 7.5, seed: 99, seconds: 20, width: 512, height: 512, createdAt: "2026-12-01T09:00:00Z" },
    ]));
    const { app, page, problems } = await launch({ home });
    await page.getByRole("button", { name: /History/ }).click();
    await page.getByText("File moved").waitFor();
    await page.getByRole("button", { name: /Open image: Old SD image/ }).click();
    await page.getByText(/Stable Diffusion 1.5/).waitFor();
    await shot(page, "14-old-history");
    await page.getByRole("button", { name: "Use these settings" }).click();
    assert.equal(await page.locator("#prompt").inputValue(), "Old SD image");
    assert.equal(await page.getByRole("radio", { name: "Photo" }).getAttribute("aria-checked"), "true");
    assert.equal(await page.getByRole("radio", { name: /768×768/ }).getAttribute("aria-checked"), "true", "old size falls back to this GPU's default");
    noProblems(problems);
    await app.close();
  },

  async "layout: narrow window"() {
    const { app, page } = await launch({ size: { width: 820, height: 640 } });
    await page.locator("#prompt").waitFor();
    await page.locator("#prompt").fill("narrow layout");
    await shot(page, "07-narrow");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(overflow, false, "no horizontal overflow at 820px");
    await page.getByRole("radio", { name: /1024×576/ }).scrollIntoViewIfNeeded();
    assert.ok(await page.getByRole("radio", { name: /1024×576/ }).isVisible(), "size options reachable while narrow");
    const gen = await page.getByRole("button", { name: "Generate" }).boundingBox();
    assert.ok(gen && gen.y + gen.height <= 640 + 1, "Generate stays pinned in the viewport");
    await app.close();
  },

  async "unsupported GPU is explained, nothing is installed"() {
    const { app, page } = await launch({ gpus: GPU(2048), ready: false });
    await page.getByRole("heading", { name: "Not enough GPU memory" }).waitFor();
    await page.getByText(/at least 4 GB/).first().waitFor();
    assert.equal(await page.getByRole("button", { name: /Start setup/ }).count(), 0);
    await shot(page, "08-unsupported");
    await app.close();
  },

  async "first-run setup: engine and model download, then ready"() {
    const srv = await fileServer();
    const { app, page, root, problems } = await launch({ ready: false, base: srv.base });
    await page.getByRole("heading", { name: "Set up OwnGen" }).waitFor();
    await page.getByText(/Download the image engine/).waitFor();
    await shot(page, "09-setup-start");
    await page.getByRole("button", { name: "Start setup" }).click();
    await page.getByRole("progressbar", { name: "Download the image engine" }).waitFor();
    await shot(page, "10-setup-engine");
    await page.getByRole("progressbar", { name: "Download the image model" }).waitFor({ timeout: 30000 });
    await shot(page, "10b-setup-model");
    await page.locator("#prompt").waitFor({ timeout: 30000 });
    assert.ok(fs.existsSync(path.join(root, "engine", "sd-server.exe")));
    assert.ok(fs.existsSync(path.join(root, "engine", "cudart64_12.dll")));
    assert.ok(fs.readFileSync(path.join(root, "models", "z-q3.gguf")).equals(blobs.d3));
    await shot(page, "11-after-setup");
    await page.getByText("Ready").waitFor({ timeout: 20000 });
    await page.locator("#prompt").fill("first image after setup");
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByRole("img", { name: "first image after setup" }).waitFor({ timeout: 20000 });
    noProblems(problems);
    await app.close(); srv.close();
  },


  async "a hand-picked pack: the switch changes the pack, setup offers its download, sizes stay small"() {
    // Lite is installed on a 4 GB card, but owngen-pack.txt asks for Plus (different files, not installed).
    const { app, page, root } = await launch({ ready: false });
    await app.close();
    const m = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
    install(root, m, "low");
    fs.writeFileSync(path.join(root, "owngen-pack.txt"), "Plus\n");
    const second = await launch({ root, home: fs.mkdtempSync(path.join(os.tmpdir(), "og-home-")) });
    await second.page.getByRole("button", { name: /(Start|Resume) setup/ }).waitFor({ timeout: 20000 });
    await shot(second.page, "13-forced-pack-setup");
    await second.app.close();
    fs.rmSync(path.join(root, "owngen-pack.txt"));
    const third = await launch({ root, home: fs.mkdtempSync(path.join(os.tmpdir(), "og-home-")) });
    await third.page.getByRole("button", { name: "Generate" }).waitFor({ timeout: 20000 });   // back to Lite: ready again
    await third.app.close();
  },

  async "diagnostics list each finished image with stage times and GPU memory"() {
    const { app, page } = await launch({ env: { OWNGEN_TEST_VRAM_USED: "1234", OWNGEN_FAKE_STEP_DELAY: "0.01" } });
    await page.getByText("Ready").waitFor({ timeout: 20000 });
    await page.locator("#prompt").fill("A red fox in snow");
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByRole("img", { name: "A red fox in snow" }).waitFor({ timeout: 20000 });
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Copy diagnostics" }).click();
    await page.getByText("Diagnostics copied").waitFor();
    const diag = await app.evaluate(async ({ clipboard }) => clipboard.readText());
    assert.match(diag, /--- recent images and clips \(newest last\) ---\n.*768x768 12 steps · pack Lite · total [\d.]+s \(prompt 7\.39s, sampling 31\.32s, decode 3\.64s\) · GPU memory in use 1234 MiB before, 1234 MiB after/);
    assert.doesNotMatch(diag, /A red fox/, "prompts never appear in diagnostics");
    await app.close();
  },

  async "add-ons: enlarge a picture 4x (the enlarger downloads on request), see it in History"() {
    const files = await fileServer({ chunk: 150_000, everyMs: 30 });
    const { app, page, home, problems } = await launch({ base: files.base, env: { OWNGEN_FAKE_STEP_DELAY: "0.02" } });
    try {
      await page.getByText("Ready").waitFor({ timeout: 20000 });
      await page.locator("#prompt").fill("A lighthouse at dusk");
      await page.getByRole("button", { name: "Generate" }).click();
      await page.getByRole("img", { name: "A lighthouse at dusk" }).waitFor({ timeout: 20000 });
      const enlarge = page.getByRole("button", { name: /Enlarge 4× \(1 MB download\)/ });
      await enlarge.waitFor();
      await enlarge.click();
      await page.getByRole("progressbar", { name: "Enlarger download" }).waitFor();
      await shot(page, "30-enlarger-download");
      await page.getByText(/Enlarging · part \d+ of \d+|Getting ready to enlarge/).first().waitFor({ timeout: 30000 });
      await page.getByText("Enlarged to 3072×3072").waitFor({ timeout: 60000 });
      await page.getByText(/3072×3072 · enlarged/).waitFor();
      await shot(page, "31-enlarged");
      assert.equal(await page.getByRole("button", { name: /^Enlarge 4×$/ }).count(), 1, "the button no longer mentions a download");
      const pics = path.join(home, "Pictures", "OwnGen");
      const big = fs.readdirSync(pics).filter((f) => /-4x\.png$/.test(f));
      assert.equal(big.length, 1);
      const head = fs.readFileSync(path.join(pics, big[0])).subarray(16, 24);
      assert.deepEqual([head.readUInt32BE(0), head.readUInt32BE(4)], [3072, 3072]);
      assert.match(JSON.stringify(png.readText(fs.readFileSync(path.join(pics, big[0])))), /Test enlarger 4x/);
      // History lists both, and the enlarged one says so
      await page.getByRole("button", { name: /History/ }).click();
      await page.getByRole("button", { name: /Open image: A lighthouse at dusk/ }).first().waitFor();
      assert.equal(await page.getByRole("button", { name: /Open image: A lighthouse at dusk/ }).count(), 2);
      await page.getByRole("button", { name: /Open image: A lighthouse at dusk/ }).first().click();
      await page.getByRole("complementary", { name: "Image details" }).getByText("Test enlarger 4x").waitFor();
      await page.getByRole("complementary", { name: "Image details" }).getByRole("button", { name: "Enlarge 4×" }).waitFor();
      noProblems(problems);
    } finally { files.close(); await app.close(); }
  },

  async "add-ons: the enlarger running out of memory is explained, and Generate still works"() {
    const { app, page, problems } = await launch({ enlarger: true, env: { OWNGEN_FAKE_UPSCALE: "oom", OWNGEN_FAKE_STEP_DELAY: "0.01" } });
    try {
      await page.getByText("Ready").waitFor({ timeout: 20000 });
      await page.locator("#prompt").fill("A tiny boat");
      await page.getByRole("button", { name: "Generate" }).click();
      await page.getByRole("img", { name: "A tiny boat" }).waitFor({ timeout: 20000 });
      await page.getByRole("button", { name: /^Enlarge 4×$/ }).click();
      await page.getByText(/GPU ran out of memory while enlarging/).waitFor({ timeout: 30000 });
      await shot(page, "32-enlarge-oom");
      assert.equal(await page.getByRole("button", { name: "Generate" }).isDisabled(), false, "Generate is usable after the failure");
      noProblems(problems);
    } finally { await app.close(); }
  },

  async "styles and starting picture: download a style, start from a picture, both reach the engine"() {
    const files = await fileServer({ chunk: 150_000, everyMs: 30 });
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "og-home-"));
    const pic = startingPicture(home);
    const { app, page, problems } = await launch({ home, base: files.base, env: { OWNGEN_FAKE_STEP_DELAY: "0.02", OWNGEN_TEST_PICK: pic } });
    try {
      await page.getByText("Ready").waitFor({ timeout: 20000 });
      // a style model is a download the first time it is chosen
      const chip = page.getByRole("radio", { name: /Anime \(detailed\)/ });
      await chip.waitFor();
      assert.equal(await chip.getAttribute("aria-checked"), "false");
      await chip.click();
      await page.getByRole("progressbar", { name: "Style download" }).waitFor();
      await page.getByText("Anime (detailed) style ready").waitFor({ timeout: 30000 });
      assert.equal(await chip.getAttribute("aria-checked"), "true");
      // choose a starting picture: its shape picks the size, and the safety note is shown
      await page.getByText(/Don’t make pictures of real people without their permission/).waitFor();
      await page.getByRole("button", { name: "Choose a picture…" }).click();
      await page.getByText("my-photo.png").waitFor();
      assert.equal(await page.getByRole("radio", { name: /640×896/ }).getAttribute("aria-checked"), "true", "portrait picture picks the portrait size");
      const slider = page.getByRole("slider", { name: "How much to change" });
      await slider.fill("0.5");
      await page.locator("#prompt").fill("A girl reading under a tree");
      await shot(page, "33-start-picture");
      await page.getByRole("button", { name: "Generate" }).click();
      await page.getByRole("img", { name: "A girl reading under a tree" }).waitFor({ timeout: 20000 });
      // the result goes back into History with what it came from
      await page.getByRole("button", { name: /History/ }).click();
      await page.getByRole("button", { name: /Open image: A girl reading/ }).click();
      const detail = page.getByRole("complementary", { name: "Image details" });
      await detail.getByText("Anime (detailed)").waitFor();
      await detail.getByText(/A starting picture · change 50%/).waitFor();
      // the engine got the style model and a starting picture cut to the result's size
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Copy diagnostics" }).click();
      await page.getByText("Diagnostics copied").waitFor();
      const diag = await app.evaluate(async ({ clipboard }) => clipboard.readText());
      assert.match(diag, /lora anime\.safetensors x1/);
      assert.match(diag, /init image 640x896 strength 0\.5/);
      assert.match(diag, /640x896 12 steps · style animelora · from a picture \(change 0\.5\)/);
      assert.doesNotMatch(diag, /girl reading|my-photo/, "prompts and file names never appear in diagnostics");
      await page.keyboard.press("Escape");
      // remove the starting picture; a picture from History can be used instead
      await page.getByRole("button", { name: /History/ }).click();
      await page.getByRole("button", { name: /Open image: A girl reading/ }).click();
      await detail.getByRole("button", { name: "Use as starting picture" }).click();
      await page.getByText("From your history").waitFor();
      await page.getByRole("button", { name: "Remove starting picture" }).click();
      assert.equal(await page.getByRole("slider", { name: "How much to change" }).count(), 0);
      noProblems(problems);
    } finally { files.close(); await app.close(); }
  },

  async "starting picture: one the safety filter blocks is refused"() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "og-home-"));
    const { app, page, problems } = await launch({ home, env: { OWNGEN_TEST_PICK: startingPicture(home), OWNGEN_TEST_FLAG_SOURCE: "1" } });
    try {
      await page.getByText("Ready").waitFor({ timeout: 20000 });
      await page.getByRole("button", { name: "Choose a picture…" }).click();
      await page.getByText(/safety filter blocked this picture/).waitFor();
      assert.equal(await page.getByRole("slider", { name: "How much to change" }).count(), 0, "no starting picture was set");
      noProblems(problems);
    } finally { await app.close(); }
  },

  async "first-run setup: a missing Visual C++ runtime is explained before downloading"() {
    const { app, page } = await launch({ ready: false, env: { OWNGEN_TEST_MISSING_RUNTIME: "msvcp140_atomic_wait.dll" } });
    await page.getByRole("button", { name: "Start setup" }).click();
    await page.getByText(/Visual C\+\+ Redistributable/).waitFor({ timeout: 20000 });
    assert.ok(await page.getByRole("button", { name: "Download from Microsoft" }).isVisible());
    await shot(page, "12b-setup-vcredist");
    await app.close();
  },

  async "first-run setup: failure is shown and can be retried"() {
    const { app, page } = await launch({ ready: false, base: "http://127.0.0.1:1/" });
    await page.getByRole("button", { name: "Start setup" }).click();
    await page.getByRole("alert").waitFor({ timeout: 60000 });
    await page.getByText(/download failed/i).waitFor();
    await shot(page, "12-setup-failed");
    assert.ok(await page.getByRole("button", { name: "Try again" }).isVisible());
    await app.close();
  },
};

(async () => {
  assert.ok(ELECTRON, "set ELECTRON=/path/to/electron");
  let failed = 0;
  const only = process.env.ONLY;
  for (const [name, fn] of Object.entries(scenarios)) {
    if (only && !name.includes(only)) continue;
    try { await fn(); console.log("PASS", name); } catch (e) { failed++; console.log("FAIL", name, "\n ", e.stack.split("\n").slice(0, 6).join("\n  ")); }
  }
  console.log("screenshots:", SHOTS);
  process.exit(failed ? 1 : 0);
})();
