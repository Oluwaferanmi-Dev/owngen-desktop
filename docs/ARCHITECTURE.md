# Architecture

```
OwnGen.exe (Electron)        engine/     stable-diffusion.cpp release (sd-server.exe, CUDA 12 DLLs) + .owngen-engine.json
 ├ main.cjs  IPC, window     models/     Z-Image-Turbo GGUF, Qwen3-4B GGUF, FLUX VAE, NSFW classifier (.onnx)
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
 ├ preload.cjs  narrow typed API (contextIsolation, sandbox, strict CSP)
 ├ engine-manifest.json  pinned engine archives, model files (URL, size, SHA-256) and tiers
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
- **Privacy:** the log never contains prompts (sd-server runs without `-v`; its output is logged without progress bars).

## sd-server API used (native, `/sdcpp/v1`)
- `GET /capabilities` — readiness check after launch (answers in about 2 s; models load later).
- `POST /img_gen` `{prompt, negative_prompt:"", width, height, seed, batch_count:1, sample_params:{sample_steps, guidance:{txt_cfg:1}},
  vae_tiling_params:{enabled}, output_format:"png", embed_image_metadata:false}` → 202 `{id}`.
- `GET /jobs/{id}` polled every 250 ms → `status` queued/generating/completed/failed/cancelled, `progress.stage`
  (loading, preparing, sampling with completed/total, vae_decode), `result.images[0].b64_json`, `error`.
- `POST /jobs/{id}/cancel`.
Progress maps to the app's stages: starting → loading (per model part, with a bar) → preparing → generating (step x of y) →
finishing → checking (content filter). A "loading" after sampling (the VAE loads late) is shown as finishing.

## Error codes (engine.cjs, safety.cjs, setup.cjs)
`out_of_memory, worker_crashed, generation_failed, model_invalid, engine_missing, engine_missing_dll, driver, startup_timeout,
busy, bad_params, cancelled, filtered, safety_unavailable` and setup's `vc_redist_missing, disk_space, download_failed,
engine_invalid, cancelled` plus the hardware statuses. Out-of-memory/driver/model problems are recognised from the engine's
output during the current image only.
`OWNGEN_FAKE_ENGINE=1` swaps in `tests/fixtures/fake-sd-server.cjs` (same API) and a fake filter, for the automated tests.

## Not built yet
Licensing/activation, signed installer + uninstaller, auto-update, app icon in the .exe, code signing, video on the new engine,
a user choice of a smaller pack (to save data), cleanup of 0.3's `runtime/`, `model/`, `video/` folders (diagnostics lists them).
