# OwnGen desktop

Windows desktop app that generates images, and short video clips, locally on an NVIDIA GPU (Windows 10/11, 4 GB VRAM minimum for images,
6 GB for video, built mainly for 6–8 GB+ cards).
Electron + React front end; **stable-diffusion.cpp** (`sd-server`, CUDA 12) runs **Z-Image-Turbo** (Apache 2.0) for images and,
as an optional pack, **Wan 2.2 TI2V 5B + FastWan** (Apache 2.0) for video, in the background.

**Status: pre-release (0.5.0).** Everything that can be tested without an NVIDIA GPU has automated tests, and the whole app was run
end to end with the real engine, model and content filter on a CPU (Linux). **Not yet verified:** the Windows CUDA engine on a real
card, speed and memory per tier, video on any GPU, the content-filter threshold on real images, and a clean Windows machine — see [docs/TESTING.md](docs/TESTING.md).
License activation is built (Gumroad key, one PC, works offline) but switched off until the license service is deployed;
the signed installer is not implemented yet.

## What it does
- First-run setup inside the app: GPU/driver/VRAM check and Visual C++ runtime check → disk-space check → image engine
  (two pinned stable-diffusion.cpp release archives, about 1.0 GB, SHA-256 checked, unpacked by our own ZIP reader) → model pack
  for this PC (resumable, SHA-256 checked, pinned to Hugging Face commits). **Repair** re-checks every file.
- Model packs by GPU memory, capped by system RAM (weights live in RAM and move to the GPU while used):

  | Pack | GPU | Files | Download |
  |---|---|---|---|
  | Lite | 4 GB | Z-Image-Turbo Q3_K + Qwen3-4B Q4_K_M | ~6.1 GB |
  | Standard | 6 GB | Q4_K + Qwen3-4B Q4_K_M | ~6.8 GB |
  | Plus | 8–10 GB | Q6_K + Qwen3-4B Q6_K | ~9.0 GB |
  | Max | 12 GB+ (and 16 GB RAM) | Q8_0 + Qwen3-4B Q8_0 | ~11.3 GB |

  Plus the engine (~1.0 GB). The thresholds are first estimates, to be tuned with the test-kit results.
- Create: prompt, style presets, Quick/Balanced/Detailed (5/8/12 steps), sizes (4 GB cards: 768×768, 640×896, 1024×576;
  6 GB+: 1024×1024, 832×1216, 1216×832, 1344×768), steps, seed. No negative prompt or "prompt strength": the model is
  distilled to run without guidance, so they would do nothing.
- Live progress (model loading, steps), cancel, clear errors (out of memory, driver, missing Windows component, damaged files, content filter).
- **Content filter:** every image is checked on the CPU by an NSFW classifier (AdamCodd/vit-base-nsfw-detector, Apache-2.0,
  quantized ONNX, ~88 MB) before it is shown or saved. It fails closed. Threshold `safetyThreshold` (default 0.8) in `engine-manifest.json`.
- History with thumbnails, reuse settings, save as, copy, show in folder, remove/delete. Images go to `Pictures\OwnGen` as PNG with
  the prompt, seed and steps in the file's text fields. History from 0.3 (SD 1.5 images, videos) still shows.
- **License:** Gumroad key, one active PC per key. Activation sends the key and an anonymous device ID to OwnGen's license
  service (`license-server/`, a Cloudflare Worker), which returns a signed pass the app checks offline; a weekly recheck when
  online ends the license after a refund or a move. Settings → Deactivate this PC frees the key. Off in test builds
  (`license-config.json` → `"required": false`).
- Prompts and images never leave the PC. The only network use is setup downloads and the license check. The engine listens on 127.0.0.1 only, on a
  random port, and needs a random per-session key.
- **Enlarge, styles, image to image (0.6.0):** *Enlarge 4×* makes a picture four times larger with Real-ESRGAN (67 MB, downloaded
  the first time; run by the engine's `sd-cli` in tiles, so it fits small cards). *Anime (detailed)* is a style model (LoRA, 85 MB,
  downloaded when first chosen). *Starting picture* (Create → image) redraws a picture of the user's own from a prompt. The starting
  picture and the result both go through the content filter. See [docs/TESTING.md](docs/TESTING.md) §10 for what is and isn't tested.
- **Video (Beta, 0.5.0):** text to video, 2 or 5 seconds at 16 fps, 832×480 or 480×832, on cards with 6 GB+ and PCs with 12 GB+ RAM.
  Optional pack of about 7.8 GB (Wan 2.2 TI2V 5B Q4_K_M, FastWan 3-step LoRA, UMT5-XXL Q4_K_M, TAEHV decoder), downloaded from
  Create → Video. The engine returns the frames as an MJPG AVI; OwnGen checks up to 7 frames with the content filter, then saves
  an H.264 MP4 (WebCodecs in a hidden window, hardware encoder when Windows offers one, else Electron's built-in one; our own
  MP4 writer in `lib/mp4.cjs`). `owngen-video.txt` next to `OwnGen.exe` switches video on below the minimum for testing.
  Research and numbers: [docs/VIDEO_PLAN.md](docs/VIDEO_PLAN.md). (0.3's AnimateDiff video was retired with the old engine.)

## Develop
Node 22.
```sh
ONNXRUNTIME_NODE_INSTALL=skip npm ci   # skip onnxruntime-node's optional Linux CUDA download
npm run build        # type-check + bundle the UI
npm test             # Node tests: params, hardware, downloader, ZIP reader, PNG, AVI reader, MP4 writer, engine client (fake sd-server), setup, content filter, history
```
- Content filter against the real model: `OWNGEN_SAFETY_MODEL=/path/to/model_quantized.onnx npm test`.
- UI end-to-end (real Electron + fake engine, needs a display or `xvfb-run`; see the header of `tests/e2e.cjs`):
  `ELECTRON=/path/to/electron NODE_PATH=/path/to/playwright/node_modules xvfb-run -a node tests/e2e.cjs ./shots`
- Run the app with a real engine on any OS: build or download stable-diffusion.cpp and start OwnGen with
  `OWNGEN_SD_SERVER=/path/to/sd-server` (setup then skips the engine download and uses that binary).

Build the Windows package (also what CI does): `bash build.sh` → `OwnGen-Windows-x64.zip`.
CI also starts the packaged app on Windows with `OWNGEN_SELFTEST=encoder` to check that it can write and play back an MP4.

## Layout
See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Troubleshooting: [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).
Why this model and engine: [docs/NEW_ENGINE_PLAN.md](docs/NEW_ENGINE_PLAN.md). Third-party licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
