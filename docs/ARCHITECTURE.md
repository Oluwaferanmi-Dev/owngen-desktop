# Architecture

```
OwnGen.exe (Electron)        engine/     stable-diffusion.cpp release (sd-server.exe, CUDA 12 DLLs) + .owngen-engine.json
 ├ main.cjs  IPC, window     models/     Z-Image-Turbo GGUF, Qwen3-4B GGUF, FLUX VAE, NSFW classifier (.onnx)
 │                           models/upscale/ lora/  optional: Real-ESRGAN x4plus; style models (LoRAs), one folder that holds nothing else
 │                           models/video/  optional video pack: Wan 2.2 5B GGUF, UMT5-XXL GGUF, TAEHV; lora/ FastWan LoRA
 ├ lib/                      downloads/  partial downloads (resumable); engine archives are deleted after unpacking
 │  ├ hardware.cjs  nvidia-smi probe, support verdict, Visual C++ runtime check
 │  ├ setup.cjs     checks → engine (download + unzip) → model pack → verify; repair
 │  ├ engine.cjs    runs sd-server privately and talks to its job API; crash/cancel/error mapping
 │  ├ safety.cjs    NSFW check with onnxruntime-node (CPU); fails closed
 │  ├ download.cjs  resumable Range download, SHA-256
 │  ├ unzip.cjs     streaming ZIP reader (stored/deflate, CRC-checked, no path escapes, no ZIP64)
 │  ├ png.cjs       CRC-32, PNG decode/encode, text chunks
 │  ├ params.cjs    presets, sizes, tiers, validation (source of truth)
 │  ├ history.cjs   history.json + thumbnails          store.cjs / log.cjs / paths.cjs
 │  ├ avi.cjs       reads the engine's MJPG AVI (one JPEG per frame)
 │  ├ mp4.cjs       writes H.264 samples into an MP4 (faststart); shared with the encoder page
 │  ├ encoder.cjs   hidden window that encodes frames to H.264 with WebCodecs (encoder.html + encoder.js from src/encoder.ts)
 │  ├ selftest.cjs  OWNGEN_SELFTEST=encoder: encode and play back a test clip, then exit (used by CI on Windows)
 │  ├ license.cjs   license activation: device ID, signed pass checked offline, weekly recheck, deactivate
 ├ preload.cjs  narrow typed API (contextIsolation, sandbox, strict CSP)
 ├ engine-manifest.json  pinned engine archives, model files (URL, size, SHA-256) and tiers
 ├ license-config.json   license service URL, its public key(s), and whether this build requires activation
 ├ license-server/       the license service (Cloudflare Worker + D1); not packaged with the app
 └ src/*.tsx → studio.js  React UI: Setup, Unsupported, Studio (Create), History
```

## Decisions
- **Engine: stable-diffusion.cpp `sd-server`** (MIT), pinned to release `master-1218-1f84309`, Windows CUDA 12 build plus the
  matching cudart archive from the same release. No Python, no PyTorch, no pip. The project moves fast and its API changes,
  so OwnGen pins one release and checks it by SHA-256; upgrading means re-testing.
- **Model: Z-Image-Turbo** (Apache 2.0), GGUF from `leejet/Z-Image-Turbo-GGUF`; text encoder Qwen3-4B-Instruct-2507 GGUF
  (`unsloth/…`); VAE `ae.safetensors` (open copy in `Comfy-Org/Z-Image-Turbo`). All pinned to commits. 8 steps, `txt_cfg` 1.0.
- **Every tier runs with `--offload-to-cpu --attn-type off,diffusion=flash`**: weights stay in system RAM and each part moves to the
  GPU while it runs, so peak VRAM is about one part plus its working memory. This is why packs are capped by RAM too.
  The Lite pack also turns on VAE tiling per request. Tiers: `tierFor` in params.cjs; files: `tiers` in engine-manifest.json.
- **Sizes**: 4 GB cards get 768×768 / 640×896 / 1024×576 until real tests show the 1-megapixel sizes fit; 6 GB+ get
  1024×1024 / 832×1216 / 1216×832 / 1344×768. All multiples of 16.
- **Engine process**: started on first use (warm-up when the Create screen opens), stays running so the model stays loaded
  (models load lazily on the first image). Listens on 127.0.0.1 on a random free port; a random key is passed in a file
  (`--api-key-file`, not on the command line) and requests without it get 401. Its PID is recorded; if OwnGen crashed, the
  next launch stops the leftover engine (after checking the process name) so it does not hold GPU memory.
- **Content filter**: Z-Image has no built-in safety checker, so OwnGen checks every finished image (PIL-style bilinear resize
  to 384×384 in pure JS, ViT classifier, softmax; label 1 = nsfw) before showing or saving it. If the checker cannot load or run,
  the image is not shown. The threshold needs calibration on real outputs.
- **Visual C++ runtime**: sd-server, its DLLs and onnxruntime need the VC++ 2015–2022 x64 runtime (checked with the PE import
  tables). Setup checks System32 for the DLLs first and links to Microsoft's installer if any are missing; if the engine still
  exits with STATUS_DLL_NOT_FOUND, the error says the same.
- **Everything the UI needs goes through `window.owngen`**; handlers return `{ok,value}|{ok:false,code,message}`.
  The renderer cannot open arbitrary URLs or paths.
- **Video (Beta):** a separate pack (`video` and `files` in engine-manifest.json; `installVideo` in setup.cjs), offered when
  `videoFor` in params.cjs allows it (6 GB VRAM and 12 GB RAM; `owngen-video.txt` or `OWNGEN_VIDEO=1` for testing). The engine
  is restarted with the video arguments (`--diffusion-model` Wan 2.2 TI2V 5B, `--t5xxl`, `--tae`, `--lora-model-dir`) when the user
  switches to Video, and back when they switch to Image. FastWan recipe per request: LoRA at strength 1, LCM, 3 steps,
  sigmas 1 / 0.757 / 0.522 / 0, `txt_cfg` 1, 16 fps, 33 or 81 frames (4n+1). The engine must keep the LoRA in its own folder:
  it scans every file in `--lora-model-dir` and refuses links that lead outside it.
  The clip comes back as an MJPG AVI; up to 7 evenly spaced frames go through the content filter (any hit blocks the clip),
  then a hidden window encodes H.264 (Constrained Baseline, hardware first, else software) and `mp4.cjs` writes the MP4 to
  `Pictures\OwnGen`. The middle frame is kept as the history poster.
- **Licensing:** Gumroad sells OwnGen and issues the key; one key = one active PC. The app sends the key and a device ID
  (SHA-256 of Windows' MachineGuid with an OwnGen prefix, or a random ID if that can't be read) to the license service
  (`license-server/`), which checks the key with Gumroad, binds it to that device in D1 and returns a pass signed with
  Ed25519. The app checks the pass offline at every start against `publicKeys` in `license-config.json`, so it works
  without internet after activation. When online it rechecks every 7 days (and retries 6 h after a failed try): a refund,
  dispute, disabled key or a move to another PC ends the license on this PC; being offline or the service being down never
  does. Settings → **Deactivate this PC** frees the key (needs internet); support frees it when the old PC is gone
  (`license-server/README.md`). The key is stored with Electron `safeStorage` (DPAPI) and never logged; a data folder copied
  to another PC does not carry the license. Until activated, the main process refuses setup, downloads and generation
  (`not_activated`), not only the UI. `"required": false` (test builds, and the repository until the service is live) turns
  all of this off. Development runs (not the packaged app) can use `OWNGEN_LICENSE_CONFIG`, `OWNGEN_DEVICE_ID` and
  `OWNGEN_LICENSE_CHECK_DELAY_MS`; the packaged app ignores them.
- **Privacy:** the log never contains prompts (sd-server runs without `-v`; its output is logged without progress bars).

## sd-server API used (native, `/sdcpp/v1`)
- `GET /capabilities` — readiness check after launch (answers in about 2 s; models load later).
- `POST /img_gen` `{prompt, negative_prompt:"", width, height, seed, batch_count:1, sample_params:{sample_steps, guidance:{txt_cfg:1}},
  vae_tiling_params:{enabled}, output_format:"png", embed_image_metadata:false}` → 202 `{id}`.
- `GET /jobs/{id}` polled every 250 ms → `status` queued/generating/completed/failed/cancelled, `progress.stage`
  (loading, preparing, sampling with completed/total, vae_decode), `result.images[0].b64_json`, `error`.
- `POST /vid_gen` `{prompt, negative_prompt:"", width, height, seed, video_frames, fps, sample_params:{sample_method:"lcm",
  sample_steps:3, custom_sigmas, guidance:{txt_cfg:1}}, lora:[{path, multiplier:1}], vae_tiling_params:{enabled:true},
  output_format:"avi"}` → 202 `{id}`; the finished job has the AVI in `result.b64_json`.
- `POST /jobs/{id}/cancel`.
Progress maps to the app's stages: starting → loading (per model part, with a bar) → preparing → generating (step x of y) →
finishing → checking (content filter). A "loading" after sampling (the VAE loads late) is shown as finishing. A video job loads the text encoder, then the video model
when sampling starts; the gap between the two is still shown as loading. `tiling` (decoding in tiles) is finishing.

## Add-ons (0.6.0)
- **Enlarge** (`lib/upscale.cjs`): runs `sd-cli -M upscale --upscale-model <esrgan.pth> --upscale-tile-size 128` (sd-cli ships next to
  sd-server in the engine zip) on a copy of a History picture. The image engine is stopped first to free the GPU. Progress is read
  from the tool's per-tile bar. The result is checked by the content filter (a 1024-px copy) and saved as a new History item.
- **Style models**: manifest `styles` → files in `models/lora/`. When one is installed the image engine gets `--lora-model-dir`
  (so it restarts once), and a request carries `lora: [{ path: "<file name>", multiplier }]` plus the trigger words in the prompt.
  The engine takes only a bare file name from that folder.
- **Starting picture** (image to image): `source:pick` / `source:fromHistory` hold one picture in the main process (≤ 2048 px, checked
  by the content filter). `gen:start` crops it to the result's shape, and sends it as `init_image` (base64 PNG) with `strength`.
- Add-on downloads use `setup.installExtra(id)`: one at a time, resumable, SHA-256 pinned like every other file.

## Error codes (engine.cjs, safety.cjs, setup.cjs)
`out_of_memory, worker_crashed, generation_failed, model_invalid, engine_missing, engine_missing_dll, driver, startup_timeout,
busy, bad_params, cancelled, filtered, safety_unavailable, encode_failed` and setup's `vc_redist_missing, disk_space, download_failed,
engine_invalid, cancelled` plus the hardware statuses. Out-of-memory/driver/model problems are recognised from the engine's
output during the current image only.
`OWNGEN_FAKE_ENGINE=1` swaps in `tests/fixtures/fake-sd-server.cjs` (same API) and a fake filter, for the automated tests.

## Not built yet
License service deployment (code ready, see license-server/README.md), signed installer + uninstaller, auto-update, app icon in the .exe, code signing,
a user choice of a smaller pack (to save data), cleanup of 0.3's `runtime/`, `model/`, `video/` folders (diagnostics lists them).
