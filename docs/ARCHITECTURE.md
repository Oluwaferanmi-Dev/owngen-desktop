# Architecture

```
OwnGen.exe (Electron)            runtime/ (embedded Python 3.11 + pip; libs installed on first run)
 ├ main.cjs  IPC, window         model/   (SD 1.5 fp16 files + .owngen-model.json marker)
 ├ lib/                          resources/app/  the app (this repo)
 │  ├ hardware.cjs  nvidia-smi probe + support verdict
 │  ├ setup.cjs     checks → pip → model download → verify; repair
 │  ├ download.cjs  resumable Range download, SHA-256
 │  ├ worker.cjs    owns the Python process; JSON-lines protocol; crash/cancel handling
 │  ├ params.cjs    presets, size limits per VRAM tier, validation (source of truth)
 │  ├ history.cjs   history.json + thumbnails          store.cjs / log.cjs / paths.cjs
 ├ preload.cjs  narrow typed API (contextIsolation, sandbox, strict CSP)
 └ src/*.tsx → studio.js  React UI: Setup, Unsupported, Studio (Create), History
engine.py   long-lived worker: loads the model once, streams progress, cancellable
```

## Decisions
- **Keep the Python sidecar (diffusers/PyTorch).** It is the lowest-risk way to reach a working product and 4 GB support
  (model CPU offload + attention/VAE slicing). Cost: a large first-run download (~3 GB libraries + 2.7 GB model) and a pip
  dependency at install time. Revisit (e.g. ONNX/TensorRT) only after real-hardware numbers exist.
- **Stable Diffusion 1.5 only for now**, pinned to revision `451f4fe…` (see `model-manifest.json`). The SD safety checker is
  kept, as in the prototype; flagged images are reported as "blocked by the safety filter", never shown.
- **VRAM tiers** (`limitsFor` in params.cjs, `limits_for` in engine.py — keep in sync; covered by tests):
  below 6 GB → CPU offload, max 512×640; 6 GB and up → fully on GPU, max 768×768.
- **GPU support gate** (hardware.cjs): ≥ ~4 GB VRAM, driver ≥ 452.39 (CUDA 11.8 wheels), compute capability ≥ 5.0.
  This is a *gate*, not a promise that every such card works; confirmed cards come from real testing.
- **Everything the UI needs goes through `window.owngen`**; handlers return `{ok,value}|{ok:false,code,message}`.
  The renderer cannot open arbitrary URLs or paths.
- **Privacy:** engine runs with HF/transformers offline flags; the log never contains prompts.

## Engine protocol (engine.py ⇄ worker.cjs)
Newline-delimited JSON. Requests: `load`, `generate{params,output}`, `cancel`, `shutdown`.
Events: `ready`, `stage`, `progress`, `done`, `error{code,message}`.
Error codes: `cuda_unavailable, out_of_memory, model_missing, model_invalid, libs_missing, too_large, bad_params, filtered, cancelled, worker_crashed, runtime_missing`.
`OWNGEN_FAKE_ENGINE=1` swaps in a torch-free fake used by the automated tests.

## Not built yet
Licensing/activation (Gumroad key check, one-PC enforcement, offline grace), signed installer + uninstaller,
auto-update, app-icon embedding in the .exe (needs rcedit/installer step), code signing.
