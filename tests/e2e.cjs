// End-to-end UI test against the real Electron app, using the fake engine (no GPU needed).
//   ELECTRON=/path/to/electron NODE_PATH=/path/with/playwright xvfb-run -a node tests/e2e.cjs [screenshot-dir]
const { _electron: electron } = require("playwright");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");

const ELECTRON = process.env.ELECTRON;
const SHOTS = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "og-shots-"));
fs.mkdirSync(SHOTS, { recursive: true });
const APP = path.join(__dirname, "..");
const GPU = (vramMb, extra = {}) => JSON.stringify([{ name: "NVIDIA GeForce GTX 1650", vramMb, driver: "552.22", capability: 7.5, ...extra }]);

const files = { "model_index.json": crypto.randomBytes(300), "unet/w.safetensors": crypto.randomBytes(2_000_000) };
const vfiles = { "config.json": Buffer.from("{}"), "diffusion_pytorch_model.safetensors": crypto.randomBytes(1_500_000) };
function manifestFor(base, fl = files) {
  return { revision: "t1", license: "x", url: base, files: Object.entries(fl).map(([p, b]) => ({ path: p, size: b.length, sha256: crypto.createHash("sha256").update(b).digest("hex") })) };
}

async function launch({ gpus = GPU(4096), ready = true, base = "http://127.0.0.1:1/", videoBase = "http://127.0.0.1:1/", size = { width: 1180, height: 780 }, env = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "og-home-"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "og-root-"));
  const manifest = path.join(root, "manifest.json");
  fs.writeFileSync(manifest, JSON.stringify(manifestFor(base)));
  const vmanifest = path.join(root, "vmanifest.json");
  fs.writeFileSync(vmanifest, JSON.stringify(manifestFor(videoBase, vfiles)));
  const stub = path.join(root, "python-stub");
  // Fake runtime: pip succeeds, import check reports CUDA, anything else runs real python3 (the engine).
  fs.writeFileSync(stub, `#!/bin/sh\ncase "$*" in\n *"-m pip"*) echo "Collecting torch"; sleep 0.3; echo "Downloading torch-2.5.1"; sleep 0.3; exit 0;;\n *"import torch,diffusers,PIL;print"*) echo "2.5.1 True";;\n *) exec python3 "$@";;\nesac\n`, { mode: 0o755 });
  if (ready) {
    fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
    fs.writeFileSync(path.join(root, "runtime", ".owngen-libs.json"), JSON.stringify({ version: 1 }));
    for (const [p, b] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, "model", p)), { recursive: true }); fs.writeFileSync(path.join(root, "model", p), b); }
    fs.writeFileSync(path.join(root, "model", ".owngen-model.json"), JSON.stringify({ revision: "t1" }));
  }
  const app = await electron.launch({
    executablePath: ELECTRON, args: ["--no-sandbox", "--disable-gpu", APP],
    env: { ...process.env, HOME: home, OWNGEN_ROOT: root, OWNGEN_PYTHON: stub, OWNGEN_MANIFEST: manifest, OWNGEN_VIDEO_MANIFEST: vmanifest, OWNGEN_USER_DATA: path.join(home, "data"),
      OWNGEN_TEST: "1", OWNGEN_TEST_GPUS: gpus, OWNGEN_FAKE_ENGINE: "1", OWNGEN_FAKE_VRAM: "4096", OWNGEN_LOG_STDERR: "", ...env },
  });
  const page = await app.firstWindow();
  await page.setViewportSize(size);
  const problems = [];
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(String(e)));
  return { app, page, home, root, problems };
}
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, name + ".png") });

const scenarios = {
  async "studio: generate, cancel, history, reuse"() {
    const { app, page, home, problems } = await launch({ env: { OWNGEN_FAKE_STEP_DELAY: "0.05" } });
    await page.getByRole("button", { name: "Generate" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Generate" }).isDisabled(), true, "disabled without a prompt");
    await shot(page, "01-studio-empty");
    // low-VRAM GPU: large sizes are disabled, square is fine
    assert.equal(await page.getByRole("radio", { name: /Large square/ }).isDisabled(), true);
    assert.equal(await page.getByRole("radio", { name: /Square/ }).isDisabled(), false);

    await page.locator("#prompt").fill("Warm evening light on a Lagos street");
    await page.getByRole("radio", { name: "Photo" }).click();
    await page.getByRole("radio", { name: "Quick" }).click();
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByRole("progressbar", { name: "Generation progress" }).waitFor();
    await shot(page, "02-generating");
    await page.getByRole("img", { name: "Warm evening light on a Lagos street" }).waitFor({ timeout: 20000 });
    await shot(page, "03-result");
    const pics = path.join(home, "Pictures", "OwnGen");
    assert.equal(fs.readdirSync(pics).filter((f) => f.endsWith(".png")).length, 1, "image saved to Pictures/OwnGen");

    // cancel mid-way
    await page.locator("#prompt").fill("A second image to cancel");
    await page.locator("#prompt").press("Control+Enter");
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByText("Generation cancelled").waitFor();
    assert.equal(fs.readdirSync(pics).filter((f) => f.endsWith(".png")).length, 1, "cancelled image not saved");

    // advanced controls
    await page.locator("summary", { hasText: "Advanced" }).click();
    await page.locator("#seed").fill("1234");
    await shot(page, "04-advanced");
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByRole("img", { name: "A second image to cancel" }).waitFor({ timeout: 20000 });
    await page.getByText(/seed 1234/).waitFor();

    // history
    await page.getByRole("button", { name: /History/ }).click();
    await page.getByRole("button", { name: /Open image: A second image/ }).click();
    await page.getByRole("complementary", { name: "Image details" }).waitFor();
    await shot(page, "05-history");
    await page.getByRole("button", { name: "Use these settings" }).click();
    assert.equal(await page.locator("#prompt").inputValue(), "A second image to cancel");
    assert.equal(await page.locator("#seed").inputValue(), "1234");

    // remove from history keeps the file
    await page.getByRole("button", { name: /History/ }).click();
    await page.getByRole("button", { name: /Open image: A second image/ }).click();
    await page.getByRole("button", { name: "Remove from history" }).click();
    await page.getByText("Removed from history").waitFor();
    assert.equal(fs.readdirSync(pics).filter((f) => f.endsWith(".png")).length, 2, "file kept");
    await page.close().catch(() => {});
    const bad = problems.filter((p) => !/Autofill|GPU|dbus|gpu/i.test(p));
    assert.deepEqual(bad, [], "no console errors or CSP violations");
    await app.close();
  },

  async "studio: persists settings across restarts"() {
    const first = await launch();
    await first.page.locator("#prompt").fill("persist me");
    await first.page.getByRole("radio", { name: "Anime" }).click();
    await first.page.waitForTimeout(900);
    await first.app.close();
    // relaunch with the same data dir
    const app = await electron.launch({ executablePath: ELECTRON, args: ["--no-sandbox", "--disable-gpu", APP],
      env: { ...process.env, HOME: first.home, OWNGEN_ROOT: first.root, OWNGEN_PYTHON: path.join(first.root, "python-stub"), OWNGEN_MANIFEST: path.join(first.root, "manifest.json"),
        OWNGEN_USER_DATA: path.join(first.home, "data"), OWNGEN_TEST: "1", OWNGEN_TEST_GPUS: GPU(4096), OWNGEN_FAKE_ENGINE: "1" } });
    const page = await app.firstWindow();
    await page.locator("#prompt").waitFor();
    assert.equal(await page.locator("#prompt").inputValue(), "persist me");
    assert.equal(await page.getByRole("radio", { name: "Anime" }).getAttribute("aria-checked"), "true");
    await app.close();
  },

  async "studio: engine errors are explained"() {
    const { app, page } = await launch();
    await page.locator("#prompt").fill("__oom__ a huge scene");
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByRole("alert").waitFor();
    await page.getByText(/ran out of memory|Not enough GPU memory/).first().waitFor();
    await page.getByText(/Close other apps/).waitFor();
    await shot(page, "06-error-oom");
    await page.locator("#prompt").fill("__filtered__ x");
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByText(/safety filter blocked/).waitFor();
    await app.close();
  },

  async "layout: narrow window"() {
    const { app, page } = await launch({ size: { width: 820, height: 640 } });
    await page.locator("#prompt").waitFor();
    await page.locator("#prompt").fill("narrow layout");
    await shot(page, "07-narrow");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(overflow, false, "no horizontal overflow at 820px");
    await page.getByRole("radio", { name: /Landscape/ }).scrollIntoViewIfNeeded();
    assert.ok(await page.getByRole("radio", { name: /Landscape/ }).isVisible(), "size options reachable while narrow");
    const gen = await page.getByRole("button", { name: "Generate" }).boundingBox();
    assert.ok(gen && gen.y + gen.height <= 640 + 1, "Generate stays pinned in the viewport");
    await shot(page, "07b-narrow-scrolled");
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

  async "first-run setup: install, progress, then ready"() {
    const server = http.createServer((req, res) => {
      const b = files[decodeURIComponent(req.url.slice(1))];
      if (!b) { res.statusCode = 404; return res.end(); }
      res.writeHead(200); let i = 0;
      const t = setInterval(() => { if (i >= b.length) { clearInterval(t); return res.end(); } res.write(b.subarray(i, i += 100_000)); }, 80);
      res.on("close", () => clearInterval(t));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { app, page, root } = await launch({ ready: false, base: `http://127.0.0.1:${server.address().port}/` });
    await page.getByRole("heading", { name: "Set up OwnGen" }).waitFor();
    await shot(page, "09-setup-start");
    await page.getByRole("button", { name: "Start setup" }).click();
    await page.getByRole("progressbar", { name: "Download the image model" }).waitFor();
    await shot(page, "10-setup-progress");
    await page.locator("#prompt").waitFor({ timeout: 30000 });
    assert.ok(fs.existsSync(path.join(root, "model", ".owngen-model.json")));
    await shot(page, "11-after-setup");
    await page.getByText("Loading model…").or(page.getByText("Ready")).first().waitFor();
    await app.close(); server.closeAllConnections(); server.close();
  },

  async "video (Labs): off by default, enable, install add-on, generate, play, history"() {
    const server = http.createServer((req, res) => {
      const b = vfiles[decodeURIComponent(req.url.slice(1))];
      if (!b) { res.statusCode = 404; return res.end(); }
      res.writeHead(200); let i = 0;
      const t = setInterval(() => { if (i >= b.length) { clearInterval(t); return res.end(); } res.write(b.subarray(i, i += 150_000)); }, 60);
      res.on("close", () => clearInterval(t));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { app, page, home, problems } = await launch({ videoBase: `http://127.0.0.1:${server.address().port}/`, env: { OWNGEN_FAKE_STEP_DELAY: "0.03" } });
    await page.locator("#prompt").waitFor();
    assert.equal(await page.getByRole("radio", { name: /Video/ }).count(), 0, "video hidden until Labs is on");

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("switch", { name: "Video generation (Labs)" }).check();
    await shot(page, "13-settings-labs");
    await page.keyboard.press("Escape");
    await page.getByRole("radio", { name: /Video/ }).click();
    await page.getByRole("button", { name: /Download add-on/ }).waitFor();
    await shot(page, "14-video-addon");
    // low-VRAM tier: only small video sizes
    assert.equal(await page.getByRole("radio", { name: /^Square/ }).isDisabled(), true);
    assert.equal(await page.getByRole("radio", { name: /^Small/ }).isDisabled(), false);
    await page.getByRole("button", { name: /Download add-on/ }).click();
    await page.getByRole("progressbar", { name: "Video add-on download" }).waitFor();
    await shot(page, "15-video-addon-progress");
    await page.getByRole("heading", { name: "Your video will appear here" }).waitFor({ timeout: 30000 });

    await page.locator("#prompt").fill("Ocean waves at sunset, slow motion");
    await page.getByRole("checkbox", { name: /Smooth loop/ }).check();
    await page.getByRole("button", { name: "Generate video" }).click();
    await page.getByRole("progressbar", { name: "Generation progress" }).waitFor();
    await shot(page, "16-video-generating");
    const vid = page.locator(".result video");
    await vid.waitFor({ timeout: 30000 });
    const meta = await vid.evaluate((v) => new Promise((res) => {
      const done = () => res({ duration: v.duration, w: v.videoWidth, err: v.error && v.error.code });
      if (v.readyState >= 1) done(); else { v.onloadedmetadata = done; v.onerror = done; }
    }));
    assert.equal(meta.err, null, "video decodes");
    assert.equal(meta.w, 384);
    assert.ok(meta.duration > 3 && meta.duration < 4.2, "loop clip ~3.75 s, got " + meta.duration);
    await page.getByText(/16 frames/).first().waitFor();
    assert.equal(await page.getByRole("button", { name: "Copy" }).count(), 0, "no clipboard copy for video");
    await shot(page, "17-video-result");
    const pics = path.join(home, "Pictures", "OwnGen");
    assert.equal(fs.readdirSync(pics).filter((f) => f.endsWith(".mp4")).length, 1, "MP4 saved to Pictures/OwnGen");

    // switching back to image mode still works
    await page.getByRole("radio", { name: /Image/ }).click();
    await page.locator("#prompt").fill("A still image after a video");
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByRole("img", { name: "A still image after a video" }).waitFor({ timeout: 20000 });

    await page.getByRole("button", { name: /History/ }).click();
    await page.getByLabel("Video").first().waitFor();
    await page.getByRole("button", { name: /Open image: Ocean waves/ }).click();
    await page.locator(".detail video").waitFor();
    await page.getByText(/Video · 16 frames · loop/).waitFor();
    assert.equal(await page.getByRole("button", { name: "Copy image" }).count(), 0);
    await shot(page, "18-video-history");
    await page.getByRole("button", { name: "Use these settings" }).click();
    assert.equal(await page.getByRole("radio", { name: /Video/ }).getAttribute("aria-checked"), "true");
    assert.equal(await page.getByRole("checkbox", { name: /Smooth loop/ }).isChecked(), true);
    const bad = problems.filter((p) => !/Autofill|GPU|dbus|gpu/i.test(p));
    assert.deepEqual(bad, [], "no console errors or CSP violations");
    await app.close(); server.closeAllConnections(); server.close();
  },

  async "first-run setup: failure is shown and can be retried"() {
    const { app, page } = await launch({ ready: false, base: "http://127.0.0.1:1/" });
    await page.getByRole("button", { name: "Start setup" }).click();
    await page.getByRole("alert").waitFor({ timeout: 60000 });
    await page.getByText(/Model download failed/).waitFor();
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
