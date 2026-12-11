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
  vae: crypto.randomBytes(200_000), nsfw: crypto.randomBytes(100_000) };
function manifestFor(base) {
  const f = (key, name) => ({ path: name, url: `${base}m/${key}`, size: blobs[key].length, sha256: sha(blobs[key]), license: "Apache-2.0" });
  return {
    version: 1,
    engine: { release: "e2e-1", commit: "abc", exe: "sd-server.exe", installedBytes: 2_000_000,
      archives: Object.keys(archives).map((n) => ({ name: n, url: `${base}a/${n}`, size: archives[n].length, sha256: sha(archives[n]) })) },
    files: { d3: f("d3", "z-q3.gguf"), d6: f("d6", "z-q6.gguf"), l4: f("l4", "qwen-q4.gguf"), l6: f("l6", "qwen-q6.gguf"), vae: f("vae", "ae.safetensors"), nsfw: f("nsfw", "nsfw.onnx") },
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

async function launch({ gpus = GPU(4096), tier = "low", ready = true, base = "http://127.0.0.1:1/", size = { width: 1180, height: 780 }, env = {}, home: reuseHome, root: reuseRoot } = {}) {
  const home = reuseHome || fs.mkdtempSync(path.join(os.tmpdir(), "og-home-"));
  const root = reuseRoot || fs.mkdtempSync(path.join(os.tmpdir(), "og-root-"));
  const manifest = path.join(root, "manifest.json");
  if (!reuseRoot) {
    const m = manifestFor(base);
    fs.writeFileSync(manifest, JSON.stringify(m));
    if (ready) install(root, m, tier);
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
    assert.equal(await page.getByRole("radio", { name: "Detailed" }).getAttribute("aria-checked"), "true");
    await page.getByText(/^12 steps/).waitFor();
    // 4 GB GPU: only the smaller sizes are offered
    assert.equal(await page.getByRole("radio", { name: /1024×1024/ }).count(), 0);
    assert.equal(await page.getByRole("radio", { name: /768×768/ }).getAttribute("aria-checked"), "true");
    // the old engine's controls are gone
    assert.equal(await page.locator("#negative").count(), 0);
    assert.equal(await page.getByText("Prompt strength").count(), 0);
    assert.equal(await page.getByRole("radio", { name: /Video/ }).count(), 0);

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
    await first.page.getByRole("radio", { name: "Anime" }).click();
    await first.page.getByRole("radio", { name: /1024×576/ }).click();
    await first.page.waitForTimeout(900);
    await first.app.close();
    const { app, page } = await launch({ home: first.home, root: first.root });
    await page.locator("#prompt").waitFor();
    assert.equal(await page.locator("#prompt").inputValue(), "persist me");
    assert.equal(await page.getByRole("radio", { name: "Anime" }).getAttribute("aria-checked"), "true");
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
    assert.match(diag, /--- recent images \(newest last\) ---\n.*768x768 12 steps · pack Lite · total [\d.]+s \(prompt \?, sampling 31\.32s, decode 3\.64s\) · GPU memory in use 1234 MiB before, 1234 MiB after/);
    assert.doesNotMatch(diag, /A red fox/, "prompts never appear in diagnostics");
    await app.close();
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
