# OwnGen desktop

Windows desktop app that generates images locally on an NVIDIA GPU (Windows 10/11, 4 GB VRAM minimum target).
Electron + React front end, a persistent Python worker (PyTorch + diffusers, Stable Diffusion 1.5 fp16) for inference.

**Status: pre-release (0.3.0).** Everything that can be tested without a GPU has automated tests. Real GPU generation,
the Windows install flow and a clean-machine run are **not yet verified** — see [docs/TESTING.md](docs/TESTING.md).
Licensing/activation and the signed installer are not implemented yet.

## What it does
- First-run setup inside the app: GPU/driver/VRAM check → disk-space check → GPU libraries (pip, CUDA 11.8 build) → model download
  (resumable, SHA-256 verified, pinned revision) → ready. Repair option re-verifies everything.
- Create: prompt, style presets, quality presets (Quick/Balanced/Detailed), sizes (limited by VRAM), steps, prompt strength, seed, negative prompt.
- Live progress, cancel, clear errors (out of memory, driver, missing component, safety filter).
- History with thumbnails, reuse settings, save as, copy, show in folder, remove/delete. Images go to `Pictures\OwnGen`.
- **Video (Labs, off by default):** 2-second clips (16 frames, 8 fps, MP4) from a prompt, using AnimateDiff on the same SD 1.5 model.
  Turned on in Settings → Labs; needs a separate ~1.7 GB add-on (motion model + MP4 encoder) installed from the Video tab.
  Sizes limited by VRAM (4–5 GB cards: up to 512×384). Optional "Smooth loop" (plays forward then back). See [docs/VIDEO_PLAN.md](docs/VIDEO_PLAN.md).
- Prompts, images and videos never leave the PC. The only network use is setup downloads.

## Develop
Node 22 and Python 3 (for the engine tests).
```sh
npm ci
npm run build        # type-check + bundle the UI
npm test             # Node tests: params, hardware, downloader, worker protocol, history, setup flow
pip install pillow numpy imageio-ffmpeg==0.8.2 && python3 tests/test_engine_torch.py   # engine logic with stubbed torch
```
UI end-to-end (real Electron, fake engine, needs a display or `xvfb-run`; see header of `tests/e2e.cjs`):
```sh
ELECTRON=/path/to/electron NODE_PATH=/path/to/playwright/node_modules xvfb-run -a node tests/e2e.cjs ./shots
```
Build the Windows package (also what CI does): `bash build.sh` → `OwnGen-Windows-x64.zip`.
Regenerate the model manifests (`model-manifest.json`, `video-manifest.json`): `python3 tools/make-manifest.py`.

## Layout
See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Troubleshooting: [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).
Third-party licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
