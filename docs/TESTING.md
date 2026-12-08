# Hardware & clean-machine test plan

Automated tests cover everything that does not need a GPU or Windows. **This plan covers what only your hardware can prove.**
Record results in the table at the end. Report failures with the output of **Copy diagnostics** and the log file.

## 0. What you need
- Package: `OwnGen-Windows-x64.zip` (CI artifact `OwnGen-Windows-x64` of the latest successful "Windows prototype" run on the repo).
- Ideal: (a) a clean Windows 10/11 PC/VM *without* Python, CUDA or Visual C++ redistributable, with an NVIDIA GPU (GTX 1650-class 4 GB if possible);
  (b) a second machine with a bigger card (6–8 GB+); (c) one PC with an unsupported GPU or no NVIDIA GPU (or an old driver).

## 1. Install & first launch
1. Extract the ZIP to `C:\OwnGen` (a normal writable folder). Run `OwnGen.exe`. SmartScreen may warn (unsigned) → More info → Run anyway.
2. Window opens with the OwnGen logo and the setup screen; your GPU name shows top-right; the low-memory warning appears on 4–5 GB cards.
3. **Start setup.** Watch: hardware ✓ → disk ✓ → GPU libraries (indeterminate bar, ~3 GB) → model (progress %, MB/s) → lands on the Create screen. Note total time.
4. **Critical first check:** libraries install succeeds with the bundled Python (pip bootstrap). If it fails, copy diagnostics + "Technical details".
5. If a "Visual C++" message appears, install the redistributable and press Try again (this verifies that path).

## 2. Setup resilience
6. Start setup on a fresh copy, **Cancel** mid-model-download, close the app, reopen → "Resume setup" continues (no restart from 0).
7. During model download, disable Wi-Fi for ~1 minute then re-enable (or unplug) → it should retry/fail with a clear message; Try again resumes.
8. Fill the disk (or use a small drive) → clear "needs about X GB" message before downloading.
9. Delete `model\unet\diffusion_pytorch_model.fp16.safetensors`, reopen → setup screen resumes and re-downloads only that file.
10. Create screen → force an error (see §3.9) → **Repair setup** re-verifies and returns to Create.

## 3. Generation (the big unknowns)
1. First image: prompt "a red fox in snow, photograph", Balanced, Square → image appears. Record: time to first image (includes model load), time for later images, any errors.
2. Open Task Manager → GPU → *Dedicated GPU memory*. Record peak VRAM during generation. On a 4 GB card it must not hit 100% / error.
3. Every size available on your card × Quick / Balanced / Detailed. On 4 GB: Square, Portrait, Landscape should work; Large/Wide are disabled.
4. Same seed + same settings twice → identical image. Different seed → different image.
5. **Cancel** during generation → stops within a few seconds, no file saved, next generation works.
6. Generate 20 images in a row (Quick). No slowdown/crash/memory growth (watch VRAM and RAM).
7. Styles (Photo/Cinematic/Anime…) visibly change the look; "Avoid" text has an effect; advanced steps/strength sliders apply.
8. Image quality sanity: faces/hands are SD-1.5-level; no all-black images for ordinary prompts (all-black = safety filter false positive — report prompts).
9. Provoke errors: open a GPU-heavy app/game and generate → "ran out of memory" message with advice, app stays usable, and generation works again after closing the game.
10. Put the PC to sleep and wake it; generate again. Unplug/replug laptop power; generate on battery.

## 4. Output, history, persistence
1. Images are in `Pictures\OwnGen` as PNG; open in Paint/Photos. PNG properties/metadata include prompt/seed.
2. History tab: thumbnails correct, detail panel, **Use these settings**, **Save as…**, **Copy image** (paste into Paint), **Show in folder**.
3. **Remove from history** keeps the file; **Delete image file** sends it to the Recycle Bin. Move an image file manually → tile shows "File moved" without crashing.
4. Close and reopen: history, last prompt, style, size and sliders are restored.
5. Resize/maximize/restore the window; minimum width 820 px; try 125%/150% Windows display scaling. Nothing clipped; Generate stays reachable.

## 5. Offline & privacy
1. After setup, disconnect from the internet fully → app starts and generates normally.
2. (Optional) run Wireshark/Resource Monitor during generation: no network traffic from OwnGen.

## 6. Unsupported hardware
1. PC with no NVIDIA GPU / only Intel/AMD → "No NVIDIA GPU found", no way to start setup. Old driver (<452) → "Update your NVIDIA driver". GPU < 4 GB → "Not enough GPU memory".
2. Laptop with hybrid graphics: confirm the NVIDIA GPU is detected and used (check Task Manager).

## 7. Antivirus / environment
1. Windows Defender + one third-party AV: any false positives on `OwnGen.exe`, `runtime\python.exe`, or pip-installed files?
2. Non-ASCII user name / path with spaces (e.g. `C:\Users\Zoë Okafor\OwnGen`) → setup and generation still work.
3. Run two copies at once → the second just focuses the first window.

## Results template
| Machine | GPU / VRAM / driver | RAM | Windows | Setup time | 1st image | Later image (512², Balanced) | Peak VRAM | Result / notes |
|---|---|---|---|---|---|---|---|---|

Only combinations that pass §1–§4 may be listed as "supported" on the website. The 4 GB target is **not** confirmed until a 4 GB card passes §3.
