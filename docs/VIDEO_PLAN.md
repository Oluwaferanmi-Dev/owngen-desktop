# Video generation — research and plan (new engine)

**Status (2026-12-11): built in the app as a Beta (0.5.0).** Create → Video makes 2- or 5-second clips from text on cards
with 6 GB+ and PCs with 12 GB+ RAM, after an optional 7.8 GB download; clips are checked by the content filter and saved
as MP4. Tested here: the whole flow in the real app with the real engine and models on a CPU (section 4b), and the MP4
writer (plays back in Chromium, checked with ffprobe). **Not yet tested:** any GPU (speed, memory, 4 GB feasibility) and
the MP4 encoder on Windows (CI checks it on every build from 0.5.0). Owner decisions: images first; video inside the
$29.99 licence; **6 GB cards and up**, 4 GB only if a test shows it works (`owngen-video.txt` switches it on for that
test); **text-to-video only** (2026-12-10).

Labels used below: **tested** = run here and seen working; **from docs** = the engine's own documentation or the model
card; **estimate** = worked out from other numbers, not measured; **unknown** = needs a real GPU.

## 1. Summary

- The engine OwnGen already ships (stable-diffusion.cpp `master-1218-1f84309`) can make video. Its server has a
  `POST /sdcpp/v1/vid_gen` job with the same start / progress / cancel flow the image code uses, and it returns one
  finished file (WebM, animated WebP or AVI). **Tested.**
- Recommended model: **FastWan2.2-TI2V-5B** (Wan 2.2 TI2V 5B distilled to 3 steps by the FastVideo team, Apache-2.0).
  OwnGen uses it for text-to-video only. A 2-second 832×480 clip from a text prompt came out clean on the CPU proof run.
  **Tested** (CPU only).
- The **tiny decoder TAEHV** (`taew2_2`, 22 MB, MIT) makes the last step about 10× faster than the 1.4 GB Wan 2.2 VAE and
  needs far less memory, with a small loss of sharpness. **Tested** (CPU only).
- Video pack download: about **7.8 GB**. The 1.4 GB Wan 2.2 VAE is not needed: text-to-video only decodes, and TAEHV
  does that. RAM in use during a 2-second
  clip: 8.6 GiB. **Tested** (CPU only; on a GPU most of the weights still sit in RAM because of `--offload-to-cpu`).
- Speed on David's RTX 3050 4 GB, **estimate**: about 11 s for the 3 drawing steps of a 2-second 832×480 clip, so well under
  a minute per clip if memory fits. Whether it fits in 4 GB is **unknown**.

## 2. What the engine supports (checked in the shipped binary and its docs at the pinned commit)

| Family | Sizes | Verdict for OwnGen |
|---|---|---|
| **Wan 2.2 TI2V 5B / FastWan 3-step** | 5B; text encoder UMT5-XXL; Wan 2.2 VAE or TAEHV | **Pick.** Apache-2.0, fits the RAM/VRAM budget, 3 steps |
| Wan 2.1 T2V 1.3B (+ VACE 1.3B) | 1.3B; UMT5-XXL; Wan 2.1 VAE | Fallback for 4 GB if 5B does not fit. 480p, 20+ steps with CFG, so slower per clip |
| Wan 2.1 / 2.2 14B (T2V, I2V, A14B MoE, S2V) | 14B (A14B = two 14B experts) | Too heavy for 4–8 GB cards and 16 GB RAM |
| LingBot-Video Dense 1.3B / MoE 30B-A3B | 1.3B; Qwen3-VL-4B text encoder | Apache-2.0, small, but built for robotics ("embodied") video and expects structured JSON prompts from a rewriter model. Not for ordinary users |
| LTX-2.3 / LTX-2.5 | 22B + Gemma 12B text encoder | Too heavy; licence needs a paid licence above $10M revenue |
| HunyuanVideo 1.5 | 8.3B + Qwen2.5-VL 7B | Too heavy for the target cards (licence not checked) |
| MiniMax-H3 / HyperFlow H3 (video + audio) | 33B, ~42 GB download | Far too heavy; licence terms contested |
| AnimateDiff (SD 1.5) | — | Only through DGL scripts, not the video API; quality was the 0.3 problem |

Other engine facts:
- **Output formats:** `webm` (VP8, built in), `webp` (animated), `avi` built in. `mp4` only through an external FFmpeg
  program, which OwnGen will not ship (H.264 patents, FFmpeg licensing). **From docs, webm tested.**
- **Frame counts** are rounded up to 4n+1 for Wan (33 frames = 2.06 s at 16 fps; 81 frames = 5.06 s). **From docs, tested.**
- **Model switching:** the server can select a different model per request ("recipes"), so images and video might share
  one engine process. **From docs, untested.** With 16 GB RAM the image pack (~6–11 GB) and the video pack (~8 GB) cannot
  both stay loaded, so the app must unload one before using the other (`--weight-residency-ttl`, or restart the engine).
- **LoRA on quantized models** works in "forward" mode (applied during each step). **Tested.**

## 3. Candidate files (pinned, checked by SHA-256 during the proof run)

| File | Source (HF repo @ commit) | Size | Licence |
|---|---|---|---|
| `Wan2.2-TI2V-5B-Q4_K_M.gguf` | QuantStack/Wan2.2-TI2V-5B-GGUF @ 57437632 | 3,433,116,000 | Apache-2.0 |
| `Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors` | hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF @ 9873ba17 | 660,874,456 | Apache-2.0 (tag) |
| `umt5-xxl-encoder-Q4_K_M.gguf` | city96/umt5-xxl-encoder-gguf @ b535255b | 3,655,145,312 | Apache-2.0 |
| `taew2_2.safetensors` | madebyollin/taehv (GitHub, `main`; pin a commit before shipping) | 22,848,048 | MIT |
| `wan2.2_vae.safetensors` (not needed for text-to-video; only if TAEHV quality is judged too soft) | Comfy-Org/Wan_2.2_ComfyUI_Repackaged @ 5df3a4a3 | 1,409,400,960 | Apache-2.0 |

SHA-256: 5B Q4_K_M `95b19697…52655e2`, FastWan LoRA `79290493…4e2f681c`, UMT5 Q4_K_M `17cf97a5…67584a40`,
TAEHV `b84609b2…a1f5325`, Wan 2.2 VAE `e40321bd…5fed156` (full values in the setup manifest when it is built).

Notes:
- The FastWan LoRA is a third-party extraction of the official FastWan weights. Cleaner option before release: convert the
  official `FastVideo/FastWan2.2-TI2V-5B-FullAttn-Diffusers` transformer (10 GB, Apache-2.0) to one merged GGUF with the
  engine's own `convert` mode and host it in a free Hugging Face repo owned by OwnGen. That removes the dependency on a
  third party and the per-step LoRA cost. Needs an owner decision (it creates an OwnGen HF account; no cost).
- **Rejected:** `quanhaol/Wan2.2-TI2V-5B-Turbo` (4-step). Its source repo states no licence and ships a pickle (`model.pt`);
  one repackager says CC BY-NC-SA (non-commercial). Not usable in a paid app.

## 4. Proof run (CPU only: 4-core Xeon 2.3 GHz, 15 GB RAM, no GPU; engine `sd-server` Linux build of the pinned commit)

All runs: FastWan preset (LCM, 3 steps, CFG 1, sigmas 1, 0.757, 0.522, 0), 16 fps, through `POST /sdcpp/v1/vid_gen`.

| Run | Size, frames | Decoder | Prompt | Drawing (3 steps) | Decode | Peak RAM | Result |
|---|---|---|---|---|---|---|---|
| Text → video | 320×192, 17 | Wan 2.2 VAE | 10.5 s | 23 s | 305 s | 11.0 GiB | Mush: far below the model's trained size |
| Text → video | 832×480, 33 | TAEHV | 9.9 s | 240 s | 28.8 s | 8.6 GiB | **Good**: a fox trotting through falling snow, steady motion |
| Picture → video | 832×480, 33 | TAEHV | 10.1 s | 240 s | 31.2 s | 8.6 GiB | Good motion, but a visible **jump after the first frame** |
| Picture → video | 832×480, 9 | Wan 2.2 VAE | 9.9 s | 72 s | 1,108 s | 11.9 GiB | Same jump (encode 29 s with the full VAE) |
| Picture → video, picture pre-cropped to 832×480 | 832×480, 9 | TAEHV | 10.3 s | 73 s | 9.0 s | 7.8 GiB | Same jump |

The CPU times say nothing about GPU speed. They do show the relative cost: one video step at 832×480×33 costs about
1.4× one Z-Image step at 768×768 on the same CPU (80 s vs 57 s).

**GPU estimate (unverified):** David's RTX 3050 4 GB runs a Z-Image step in about 2.6 s, so a video step would be about
3.6 s: ~11 s of drawing for a 2-second clip, plus prompt reading, decoding and loading. A 5-second clip (81 frames) is
2.5× the frames and more than 2.5× the work (attention grows faster than length).

**Picture-to-video jump (out of scope now — OwnGen is text-to-video only; kept for the record):** frame 1 is the input picture; from frame 2 on, the generated clip is slightly reframed and
more saturated, then steady. It is the same with the full VAE and with the picture pre-cropped to the exact size, so it
is not the tiny decoder or the crop. The engine docs say the FastWan 3-step picture mode is the engine's own extension,
not checked against the original FastWan pipeline. Options: (a) drop the first frame, so the clip starts from a close
match of the picture (cheap, recommended to try first); (b) use the base Wan 2.2 5B (20 steps with CFG, roughly 13×
slower) for picture mode only. Decide after the GPU tests.

## 4b. In-app run (0.5.0, same CPU-only machine, 11 Dec 2026)

The real app (Electron, fake 8 GB GPU so video is offered) with the real engine, the real video pack files and the real
content filter: Create → Video, "a red fox trotting through snow, photograph", Photo, Landscape, 2 sec, seed 42.
**Tested** (CPU only).

| Run | Total | Prompt (incl. loading the text encoder) | Drawing, 3 steps (incl. loading the video model) | Decode | MP4 encode | Result |
|---|---|---|---|---|---|---|
| 1st, files read from disk | 488 s | 112 s (load 103 s) | 338 s (load 93 s) | 28 s | 166 ms (software) | Fox trotting through snow, as in the proof run |
| 2nd, files in the OS cache | 289 s | 10 s | 245 s | 28 s | 145 ms (software) | Same clip (PSNR 48 dB against the 1st run) |

Both MP4s: H.264 Constrained Baseline, 832×480, 16 fps, 33 frames, 2.06 s, about 660 KB; they play in the app and decode
cleanly with ffmpeg. The content filter checked 7 frames in 2–3 s. Loading reads about 7 GB, so on a PC the first clip
after starting OwnGen depends heavily on disk speed (an NVMe SSD reads it in a few seconds, a hard disk in a minute or more; this machine read at about 80 MB/s).
Windows CI (`encoder-check`, no GPU) also encoded and played back a test clip with the software encoder.

## 5. Open questions (need real hardware or a decision)

1. **Minimum card.** Owner decision: 6 GB and up. Nobody on the test team has a 6 GB card yet; the engine's
   `--max-vram` budget can make the 8 GB RTX 4060 behave roughly like a 6 GB card (an approximation, since it limits the
   managed weights, not every buffer). One short run on David's 4 GB card shows whether 4 GB is worth offering at all.
2. **Speed** on the RTX 3050 4 GB and RTX 4060 8 GB, for 2-second and 5-second clips.
3. **MP4 export — built.** WebCodecs `VideoEncoder` (`avc1.42E01F`, hardware first, else the software H.264 encoder that
   ships inside Electron) in a hidden window, plus OwnGen's own small MP4 writer (`lib/mp4.cjs`), so no extra codec is
   downloaded. **Tested** on Linux (software encoder; ffprobe: H.264 Constrained Baseline, 16 fps, plays in Chromium).
   On Windows the CI job `encoder-check` encodes and plays back a test clip on every build.
4. **Safety — built.** The existing ViT filter checks 7 evenly spaced frames (first and last included); any flagged
   frame blocks the clip and nothing is saved. Text-to-video only means users cannot feed in photos of real people, which removes the main
   deepfake route.
5. **RAM and disk.** 16 GB RAM machines are fine for a 2-second clip (8.6 GiB peak); 8 GB RAM machines should not get
   video. Video adds ~7.8 GB of disk.
6. **Licences** — added to THIRD_PARTY_NOTICES: Wan 2.2 and FastWan (Apache-2.0), UMT5-XXL encoder (Apache-2.0), TAEHV
   (MIT), and the H.264 note (Electron already includes an H.264 encoder; AVC pool royalties are waived for the first
   100,000 units a year — confirm with counsel before selling at scale).

## 6. Plan

1. **Done:** research and CPU proof (this document).
2. **Video test kit** (like the Z-Image kit): downloads the pack above and makes 2-second and 5-second clips from text
   prompts, at 640×352 and 832×480, mainly on the RTX 4060 laptop (8 GB, plus a 6 GB budget run with `--max-vram`), with
   one short run on David's 3050 (4 GB). Records time, GPU memory, RAM and any crash; includes the Windows MP4 encoder
   check. Runs only after the image tests are finished.
3. **Decide** from the kit: sizes and clip lengths per card (6 GB and 8 GB+), whether 4 GB is offered, TAEHV or full VAE.
4. **Built (0.5.0, Beta):** an Image | Video switch on the Create screen; the optional video pack downloads from there
   (image-only users never download it) and can be removed in Settings; clips in History with a poster frame; content filter
   on frames; MP4 export; the engine restarts with the right model when the user switches between Image and Video.
   The owner chose to build before the GPU test kit, so step 2 and 3 now happen with the app itself (TESTING.md §8).
5. **Test and release** on the same cards, then update the website and supported-card list.

## 7. History: 0.3 design (retired)

OwnGen 0.3 ran AnimateDiff on Stable Diffusion 1.5 inside the Python engine, behind a Labs switch, saving MP4 through
imageio-ffmpeg. It was removed with the Python engine in 0.4.0 (old video items still show in History). It was never
verified on a real GPU, and the open issues from that design (H.264/FFmpeg licensing, motion-adapter licence) are the
reason the new plan avoids shipping FFmpeg.
