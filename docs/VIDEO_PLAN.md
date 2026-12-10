# Video generation — plan (Labs)

> **Update (2026-12-10, OwnGen 0.4.0): retired with the old engine.** The Labs video feature below ran AnimateDiff on
> Stable Diffusion 1.5 inside the Python engine. 0.4.0 replaces that engine with stable-diffusion.cpp and Z-Image-Turbo,
> so the video add-on, its download and its UI were removed. Old video items still show in History. Video can return on the
> new engine (stable-diffusion.cpp supports Wan 2.2 and LTX video models); that needs its own model choice, licence check and
> hardware test. The notes below describe the 0.3 design and are kept for reference.

**Status:** being built behind a **Labs switch, off by default**. Not verified on a real GPU. Not to be advertised or sold
until the hardware check (step 8) passes and the open items below are cleared. Still-image V1 must not depend on it.

## Decisions (owner, 2026-12-09)
- Model: **AnimateDiff motion adapter v1-5-3** on top of the Stable Diffusion 1.5 model OwnGen already installs.
- Output: **MP4 (H.264)**, plus a loop option.
- Delivery: a separate, optional **Video add-on** download in the app. Image-only users never download it.
- Pricing / whether video is included in the $29.99 licence: **open**.

## Why AnimateDiff first
| Model | GPU memory | Extra download | Licence | Verdict |
|---|---|---|---|---|
| AnimateDiff (SD 1.5 motion adapter) | lowest; 4 GB unproven | ~1.7 GB (reuses SD 1.5) | code Apache-2.0; **HF weights repo has no licence tag — confirm** | first |
| Wan 2.1 T2V 1.3B | 8.19 GB (vendor figure) | much larger | Apache-2.0 | later "HD video" for 8 GB+ |
| CogVideoX-2B | heavy/slow on small cards | large | Apache-2.0 | alternative to Wan |
| Stable Video Diffusion, LTX-Video | high | 30 GB+ repos | custom licences | skip |

Expectations: ~2-second clips (16 frames at 8 fps), modest resolution, some flicker. Not comparable to large hosted video models.

## Build steps
1. Labs switch (settings panel), off by default; Image/Video mode on the Create screen only when enabled.
2. Engine (`engine.py`): `generate_video` command using `AnimateDiffPipeline.from_pipe(sd_pipe, motion_adapter=…)`;
   progress/cancel; same VRAM tiers with smaller video sizes on low-memory cards; re-arm CPU offload when switching
   image↔video (from_pipe does not manage offload hooks); free the video pipeline on PCs with < 12 GB RAM; run the
   existing SD safety checker on sampled frames; MP4 via imageio-ffmpeg; poster frame for history.
3. Optional **Video add-on** setup: pinned motion adapter (SHA-256, resume) + pinned `imageio-ffmpeg`; disk check; repair.
4. Create screen: Image | Video switch, video quality and size presets, loop option, inline video preview, Save as / Show in folder.
5. History: video entries with poster thumbnail and play badge; playable in the details panel; reuse settings.
6. Tests: fake-engine video, stubbed-torch engine tests, Electron end-to-end (including real MP4 playback).
7. CI + package build.
8. **Real-GPU check (owner's hardware):** time per clip, peak VRAM/RAM, quality, 20-clip stability, on 4 GB and 8 GB+.
   Sets the minimum GPU we promise for video (proposal: "6 GB+ recommended" until 4 GB is proven).
9. Then: website copy, pricing, content-policy wording for video, supported-GPU list.

## Open items before selling video
- Confirm the AnimateDiff motion-adapter **weights licence** permits commercial use.
- **ffmpeg / H.264:** imageio-ffmpeg is BSD-2, but its bundled ffmpeg binary has its own (GPL) licence and H.264 is
  patent-encumbered. Users download it from PyPI at setup (OwnGen does not redistribute it). Get a legal view; fallback
  is WebM/animated WebP output.
- Check the signed agreement covers video, or agree the scope change in writing.
- Content policy: video raises impersonation risk; the safety checker runs on frames, but policy wording must cover video.
