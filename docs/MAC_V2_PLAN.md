# macOS support — V2 plan

**Status:** planning only. Nothing here is built or tested. V1 is Windows 10/11 + NVIDIA GPU only.
Decision recorded: **Mac is a V2 item.** Do not mention Mac support publicly until a spike (Phase 1) proves it.

> **Update (2026-12-10):** OwnGen 0.4.0 moved to stable-diffusion.cpp ([docs/NEW_ENGINE_PLAN.md](NEW_ENGINE_PLAN.md)), which changes this plan: the `engine.py` / PyTorch MPS parts below no longer apply.
> That project publishes an Apple Silicon (Metal) build, so Mac no longer needs a separate PyTorch/MPS port; it becomes a
> packaging and testing job on the same engine. A Mac test build can be tried **without** an Apple Developer account (users
> right-click → Open); the paid account (~US$99/yr) is only needed for notarization before a public Mac launch.
> Still unverified on a real Mac.

## Goal
Run OwnGen on **Apple Silicon Macs (M1 or newer)**, generating images locally, with the same product experience
(first-run setup, Create, History, repair). Intel Macs are out of scope (too slow to be useful).

## Open decisions (need the owner)
1. Is the Mac version covered by the same one-PC licence, or sold separately? (Affects licensing design and the website.)
2. Minimum Mac spec to promise (proposal: M1, 8 GB RAM as a "low-memory" tier; 16 GB+ as standard).
3. Apple Developer account ($99/yr) — needed for signing/notarization. Who owns it?
4. Release timing relative to V1 sales and the Windows hardware results.

## What already carries over
Electron shell, React UI, history, settings, downloader (resume + SHA-256), worker protocol, params/presets, tests.
`engine.py` already has swappable backends (`FakeBackend`, `TorchBackend`), so a Mac backend slots in beside them.

## What must change
| Area | Windows today | Mac V2 |
|---|---|---|
| Engine backend | PyTorch + CUDA 11.8 | PyTorch **MPS** first (Option A), later Core ML or MLX if speed demands |
| Hardware check (`lib/hardware.cjs`) | `nvidia-smi`, VRAM, driver | Detect arm64 + macOS version + total RAM; reject Intel Macs |
| Memory tiers (`lib/params.cjs`, `engine.py`) | By dedicated VRAM | By unified memory (e.g. 8 GB → low tier; 16 GB+ → standard); keep both files in sync |
| Setup (`lib/setup.cjs`) | CUDA torch from pytorch.org (~3 GB) | Standard macOS torch wheel (much smaller), same diffusers set; same model download |
| Python runtime (`build.sh`, `lib/paths.cjs`) | Embeddable Python 3.11 zip (`runtime\python.exe`) | Relocatable macOS Python (e.g. python-build-standalone), `runtime/bin/python3` |
| Packaging | ZIP with Electron win32 | Electron darwin-arm64 → `.app` → `.dmg`; **code-sign + notarize** (hardened runtime, entitlements for the bundled Python) |
| Paths | `Pictures\OwnGen`, `%APPDATA%` | `~/Pictures/OwnGen`, `~/Library/Application Support/OwnGen` (Electron handles most) |
| Website, licence, docs | Windows only | Mac requirements, download, FAQ; licence terms per decision 1 |

## Engine options
- **A. PyTorch MPS (start here):** reuses diffusers and the same model files. Risks: MPS precision quirks (fp16 can give
  black/garbled images on some PyTorch versions → may need fp32 for the VAE), slower than B/C.
- **B. Core ML (Apple's Stable Diffusion conversion):** fastest/most efficient, native. Needs converted model files
  (separate download and licence check) and a different engine path.
- **C. MLX:** fast on Apple Silicon; newer ecosystem; another engine to maintain.
Recommendation: ship A as a "Mac preview"; move to B or C only if measured speed is unacceptable.

## Phases
**Phase 0 — Decide (owner).** Answer the open decisions above. Windows V1 hardware testing should be done first.

**Phase 1 — Spike (needs a real Apple Silicon Mac).** Run `engine.py`-style generation with PyTorch MPS on 8 GB and 16 GB
Macs. Measure: time per 512×512 image (Quick/Balanced), peak memory, image quality (no black/garbled output), stability over
20 images. **Exit criteria:** acceptable speed and quality on 8 GB; otherwise evaluate Core ML/MLX before continuing.

**Phase 2 — Port.**
- Add `MpsBackend` to `engine.py` with unified-memory tiers; unit tests with stubbed torch (as `tests/test_engine_torch.py`).
- Platform-aware `hardware.cjs` / `setup.cjs` / `paths.cjs` with tests (macOS paths, arm64 gate, Intel rejection).
- Mac build script producing a `.app`; GitHub Actions on a `macos-14` (Apple Silicon) runner; sign + notarize step.
- Mac-specific UI strings (Finder instead of Explorer, "Recycle Bin" → "Trash").

**Phase 3 — Test and release.**
- Real-Mac test plan like `docs/TESTING.md`: clean macOS install, Gatekeeper/notarization, 8 GB vs 16 GB, offline use,
  sleep/wake, repair, non-ASCII paths, battery.
- Update website (requirements, download, FAQ), legal text and licence rules; only then list supported Macs.

## Risks
- MPS image-quality/performance problems force a second engine (B/C) — mitigated by the Phase 1 spike.
- Notarization of a bundled Python + native libraries is fiddly; budget time for entitlement issues.
- 8 GB Macs may be too slow/limited; may need to set the minimum at 16 GB.
- Cannot be developed or verified without access to real Apple Silicon hardware.

## Not in scope
Intel Macs, iOS/iPadOS, Linux, AMD/Intel GPUs on Windows.
