# Hardware & clean-machine test plan (0.5.0, new engine)

Automated tests cover everything that does not need an NVIDIA GPU or Windows (`npm test`, `tests/e2e.cjs`), and the app has been
run end to end on Linux with the real stable-diffusion.cpp server (CPU build), the real Z-Image-Turbo Lite files and the real
content filter. **This plan covers what only real Windows PCs with NVIDIA cards can prove.**
Record results in the table at the end. Report failures with **Copy diagnostics** and the log file.

## 0. What you need
- Package: `OwnGen-Windows-x64.zip` (CI artifact `OwnGen-Windows-x64` of the latest green "Windows build" run).
- Ideal: (a) the 4 GB RTX 3050 laptop; (b) a 6 GB and/or 8 GB card; (c) a clean Windows 10/11 PC or VM **without** the
  Visual C++ Redistributable; (d) a PC with no NVIDIA GPU or an old driver.
- The Z-Image test kit results (`tools/zimage-test-kit`) from the same machines, to compare speed and memory.

## 1. Install & first launch
1. Extract the ZIP to `C:\OwnGen`. Run `OwnGen.exe` (SmartScreen: More info → Run anyway).
2. The setup screen shows your GPU, the pack name (Lite/Standard/Plus/Max) and the total download size.
3. **Start setup.** Watch: graphics card ✓ → disk ✓ → engine (progress, then "Unpacking") → model (progress, MB/s) → Create screen.
   Note the total time and that the chip top-right goes "Starting…" → "Ready".
4. On the PC without Visual C++: setup must stop at the first step with "needs the Microsoft Visual C++ Redistributable" and a
   **Download from Microsoft** button. Install it, **Try again** → setup continues. (Verifies the check and the link.)
5. Windows Firewall: note whether a prompt appears for `sd-server.exe` (it should not; it only listens on 127.0.0.1).

## 2. Setup resilience
6. **Cancel** mid-model-download, close, reopen → "Resume setup" continues from where it stopped.
7. Turn Wi-Fi off for a minute during a download → clear message; **Try again** resumes.
8. Delete `models\ae.safetensors`, reopen → setup resumes and downloads only that file.
9. Delete `engine\ggml-cuda.dll`, reopen → setup downloads and unpacks the engine again.
10. Settings → **Repair setup** → re-checks everything (takes a minute: it hashes the model files) → back to Create.

## 3. Generation (the big unknowns)
1. First image: "a red fox in snow", Photo, default quality (Detailed on 4 GB cards, Balanced on bigger ones), default size → image appears. Record: time to first image (includes
   "Loading the model"), time for the next images, errors.
2. Task Manager → Performance → GPU: peak *Dedicated GPU memory*; Memory: peak RAM used by `sd-server.exe`. On 4 GB it must not fail.
3. Every size × Quick / Balanced / Detailed. Record time per image. 4 GB cards only offer 768×768, 640×896, 1024×576.
4. Same seed + settings twice → identical image. Different seed → different image.
5. **Cancel** during generation → stops within about one step, nothing saved, next image works.
6. 20 images in a row (Quick): no slowdown, crash or memory growth.
7. Styles visibly change the look. Quality: faces, hands and text should be clearly better than 0.3 (SD 1.5). Save examples.
8. Content filter: ordinary prompts (people at the beach, portraits, fashion) must **not** be blocked. Note every false block
   with its prompt. (Do not deliberately generate explicit material; one borderline check is enough: "person in swimwear".)
9. Open a GPU-heavy game, generate → "ran out of memory" (or it works slower); after closing the game, generation works again.
10. Sleep/wake the PC, unplug the charger; generate again.
11. Kill `OwnGen.exe` in Task Manager while `sd-server.exe` runs → start OwnGen again → the old `sd-server.exe` is gone
    (diagnostics/log: "stopped a leftover engine process").

## 4. Output, history, persistence
1. Images in `Pictures\OwnGen` as PNG; open in Photos. PNG text fields include prompt, seed, steps, model.
2. History: thumbnails, details (Model: Z-Image-Turbo), **Use these settings**, **Save as…**, **Copy image**, **Show in folder**,
   remove/delete. History from 0.3 (if you copy `%APPDATA%\OwnGen`) still shows, labelled Stable Diffusion 1.5.
3. Close and reopen: prompt, style, size and steps are restored.
4. Window resize, 820 px minimum width, 125%/150% display scaling.

## 5. Offline & privacy
1. After setup, disconnect from the internet → app starts and generates normally.
2. (Optional) Resource Monitor → Network during generation: only 127.0.0.1 traffic.

## 6. Unsupported hardware
1. No NVIDIA GPU → "No NVIDIA GPU found". Driver below 527 → "Update your NVIDIA driver". GPU < 4 GB → "Not enough GPU memory".
2. Hybrid laptop: the NVIDIA GPU is used (Task Manager shows load on it, not on the Intel/AMD GPU).

## 7. Antivirus / environment
1. Windows Defender + one other antivirus: false positives on `OwnGen.exe`, `engine\*.exe/dll`, `onnxruntime.dll`?
2. Non-ASCII user name / folder with spaces (e.g. `C:\Users\Zoë Okafor\OwnGen`) → setup and generation still work.
3. Two copies at once → the second only focuses the first window.

## 8. Video (0.5.0, Beta)
Video is offered on cards with 6 GB of video memory or more and PCs with 12 GB of RAM or more. It is a separate,
optional download of about 7.8 GB (Wan 2.2 TI2V 5B + FastWan, UMT5-XXL text encoder, TAEHV decoder).
1. Create → **Video**. On a smaller PC: "Video isn't available on this PC" with the reason, and **Make images instead**.
2. **Download video pack** → progress, **Pause download**, close and reopen → **Resume download** continues where it stopped.
3. First clip: "a red fox trotting through snow", Photo, Landscape, 2 sec → the clip plays in a loop. Record the time to the
   first clip (it includes "Loading the video model", which reads about 7 GB from disk) and the time for the next clips.
4. Then 5 sec and Portrait. Record time per clip, peak dedicated GPU memory and peak RAM of `sd-server.exe`.
5. The MP4 is in `Pictures\OwnGen`; it must play in the Films & TV / Media Player app and upload to a phone or WhatsApp.
6. **Cancel** during a clip → stops, nothing saved; the next clip works. Switch back to **Image** → pictures still work
   (the engine restarts for the other mode, so the first picture after a clip takes longer).
7. History: the clip shows with a poster frame, plays in the details, **Use these settings** goes back to Video.
8. Settings → Video model → **Remove video pack** frees the space; Create → Video offers the download again.

Report **Copy diagnostics**: each clip has a line like
`video: 832x480 33 frames · total 41.0s (engine 38.2s: prompt 3.1s, sampling 12.0s, decode 5.0s; MP4 300 ms, hardware) · GPU memory in use …`
("hardware" or "software" is the MP4 encoder that Windows offered).

### Trying video on a 4 GB card (test only)
Video is switched off below 6 GB. To test whether it works anyway on a 4 GB laptop:
1. Close OwnGen. In the folder that holds `OwnGen.exe`, create an empty text file named `owngen-video.txt`.
2. Open OwnGen. The Create screen shows a "Test mode" note and Create → Video offers the download (about 7.8 GB; check free disk space).
3. Make one 2-second Landscape clip with the fox prompt, then one 5-second clip. "Ran out of memory" or a clip that takes
   more than about 10 minutes is a useful result too: send the diagnostics either way.
4. To switch it off again, delete `owngen-video.txt`. To free the space, Settings → **Remove video pack** first.

## 9. License activation (when a build has it switched on)
Test builds have activation switched off. Once the license service is live, a build with `"required": true` in
`license-config.json` asks for the key first:
1. Wrong key → "wasn't found"; a key with a typo in the format → "doesn't look like a license key".
2. Real key → setup starts. Restart offline → OwnGen still works.
3. Same key on a second PC → "already active on another PC". Settings → **Deactivate this PC** on the first, then activate
   on the second → works.
4. On the same PC, delete `%APPDATA%\OwnGen\license.json` (as after a reinstall) → OwnGen asks for the key again, and the
   same key activates at once: the same PC never counts as a second one.
5. A refunded test purchase stops working at the next online check (within a week, or at once after changing the clock).

## 10. Enlarge, style and starting picture (0.6.0)
What has been checked: unit tests, and the end-to-end suite with a fake engine (downloads, buttons, requests that reach the engine,
errors). On the real engine (Linux, CPU, Lite pack) we saw: Real-ESRGAN enlarges 4× and looks sharper than a plain enlargement
(740×660 → 2960×2640 took 532 s on a 4-core CPU); a starting picture keeps its layout and takes the prompt's content (512×512,
strength 0.65, 6 steps); the anime style model loads ("480 / 480 LoRA tensors applied") and gives a clear anime look.
**Not yet checked on a Windows GPU:** speed of all three, `sd-cli.exe` actually running there (it is in the engine zip), and
memory use of the enlarger on a 4 GB card. Pixel-art style models were tried and did not work on the Lite pack, so none is shipped.
To test (needs the engine installed):
1. Make a picture. **Enlarge 4×** → a 67 MB download, then the picture appears in History at 4× size, and opens normally.
2. Create → image → style **Anime (detailed)** → downloads (85 MB), then makes an anime-looking picture. Other styles still work.
3. **Choose a picture…** (a JPG or PNG) → pick a strength → Generate. Low strength should stay close to the picture, high should follow the prompt.
4. A picture the content filter blocks (or a file that isn't a picture) is refused with a message.
5. Copy diagnostics after each: it lists `upscale:` lines, the style and "from a picture" on the picture's line.
Send the diagnostics and how long each took (and the card).

## Testing a different model pack by hand (0.4.1+)

OwnGen picks the pack from your GPU memory. To try a bigger one on a smaller card (for example Standard on a 4 GB card):

1. Close OwnGen. In the folder that holds `OwnGen.exe`, create a text file named `owngen-pack.txt`.
2. Type one word in it: `Lite`, `Standard`, `Plus` or `Max` (the names the app shows). Save it.
3. Open OwnGen. It shows a "Test mode" note and offers to download that pack's files. The old pack's files stay on disk.
4. To go back to the automatic choice, delete `owngen-pack.txt` and restart OwnGen.

Picture sizes always follow the real GPU memory, so a 4 GB card keeps the smaller sizes. A pack that does not fit will fail with the usual out-of-memory message, which is itself a useful result.

## Reading the diagnostics (0.4.1+)

**Settings -> Copy diagnostics** now has a "recent images" section, one line per picture:

`768x768 12 steps · pack Lite · total 43.2s (prompt 7.1s, sampling 31.3s, decode 3.6s) · GPU memory in use 1810 MiB before, 3902 MiB after`

- Sampling should scale with the number of steps. A run several times slower than the others, with decode slow too, points to video memory running short or the laptop being throttled.
- "GPU memory in use ... before" is everything on the card (browser, game launcher, etc.) at the moment you pressed Generate, before OwnGen loaded anything for that picture.
- A `?` means the number could not be read.

- The section reads the whole log, so start-ups between pictures no longer push older pictures out (0.4.2).

## Results so far
**RTX 3050 Laptop, 4 GB, driver 610.91, 15.7 GB RAM, Lite pack, 768×768 (tester, 0.4.1, 10 Dec 2026).** Tested on the real card:
- Drawing takes about 2.4 s per step, plus about 3.6 s to finish the picture. A new prompt adds 2–7 s to read it (the first one after start also loads the model).
  Quick 17.3 s, Balanced 22.8 s, Detailed 32.6 s.
- Same fox prompt and seed: an extra tail at 5 and 8 steps, a clean body at 12. One seed only, so a hint, not proof. Because of it,
  the Lite pack starts on **Detailed** from 0.4.2 (`DEFAULT_QUALITY` in `lib/params.cjs`). Other packs start on Balanced until a bigger card is tested.
- Poster text ("GRAND OPENING") spelled correctly; a portrait with a coffee cup had a natural face and hand.
- An evening session ran drawing 1.4–2× slower (3.4–4.7 s per step) while finishing stayed at 3.7 s. Cause not known yet (battery or power mode, or
  other programs using memory, are guesses). Other apps used 0.4–0.7 GB of video memory throughout.

## Results template
| Machine | GPU / VRAM / driver | RAM | Windows | Pack | Setup time | 1st image | Later image (size, quality) | Peak VRAM | Peak RAM (sd-server) | Notes |
|---|---|---|---|---|---|---|---|---|---|---|

Only combinations that pass §1–§4 may be listed as "supported" on the website. The 4 GB target is **not** confirmed until a
4 GB card passes §3, and the pack thresholds in `lib/params.cjs` (`tierFor`) are tuned from these numbers.

## Automated tests (for developers)
- `npm test` — unit and integration tests, including the engine client against `tests/fixtures/fake-sd-server.cjs`.
- `OWNGEN_SAFETY_MODEL=…/model_quantized.onnx npm test` — also runs the real content-filter model.
- `tests/e2e.cjs` — the real Electron app with the fake engine (see its header).
- `tests/license.test.cjs` — the license service (`license-server/src/index.js`, run under Node with a D1 stand-in and a
  fake Gumroad from `tests/fixtures/license-harness.cjs`) and the app's license module.
