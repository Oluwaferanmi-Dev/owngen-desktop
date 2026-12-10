# New image model + engine — decision notes (2026-12-10)

**Status:** adopted in OwnGen 0.4.0 (see ARCHITECTURE.md). The Windows test kit (`tools/zimage-test-kit/`) results are still
needed to confirm speed and memory on real cards and to tune the pack thresholds. Content filter chosen: AdamCodd/vit-base-nsfw-detector
(quantized ONNX, onnxruntime-node on the CPU).

## Why
Real 0.2.0 test on an RTX 3050 4 GB laptop: the app ran, but Stable Diffusion 1.5 pictures looked amateur (warped eyes and faces,
colour blotches, melted hands). That is the base model's limit, not a bug; no setting fixes it.

## Quality ranking of open-weight models (Artificial Analysis text-to-image arena, human votes, Dec 2026)
| Model | Elo | Size | Can we ship it inside a paid app? |
|---|---|---|---|
| Ming-Image-0.2-Design (inclusionAI) | 1094 | 6B | MIT. Brand new (Nov 2026); only validated by its authors on an 80 GB GPU |
| Qwen-Image-2.1 | 1046 | 7B | **No**: Qwen Research Licence, commercial needs a separate licence |
| FLUX 3 Image Klein | 1038 | 5.6B | **No** for us: FLUX Kommunity Licence (commercial output generation for companies under US$5M revenue; not a grant to distribute the weights) |
| Fibo 2.0 | 1035 | 8B | **No**: CC BY-NC 4.0 |
| HiDream-O1-Image | 979 | 8–9B | MIT; no VRAM figure published |
| **Z-Image-Turbo** (Alibaba Tongyi) | 935 | 6B | **Yes: Apache 2.0** |
| ERNIE-Image (Baidu) | 906 | 8B | Apache 2.0, card says 24 GB GPU |
| FLUX.2 klein 4B | 836 | 4B | Apache 2.0, about 13 GB at bf16 |
| Ideogram 4 | – | ? | **No**: free weights are non-commercial; paid self-serve licence excludes customer-facing products |
SD 1.5 (current) is not ranked. Licences were read from the model cards on 2026-12-10; get legal review before launch.

## Recommendation
- **Model:** Z-Image-Turbo (8 steps, no CFG), GGUF quantised. Q3_K/Q4 for 4–6 GB cards, Q8_0 for 8 GB+. Candidate "HD" option later: Ming-Image-0.2 if it passes testing.
- **Engine:** replace Python + PyTorch + diffusers with **stable-diffusion.cpp** (MIT). It has a prebuilt Windows CUDA 12 build (~0.4 GB + 0.56 GB cudart),
  a built-in HTTP server (native async `/sdcpp/v1`, OpenAI-style `/v1`, A1111-style `/sdapi/v1`; progress polling, cancel, model stays resident), a C API, Vulkan/ROCm builds
  and a macOS arm64 (Metal) build. It also supports Wan 2.2 / LTX video models, so video can be rebuilt on it. Removes the ~3 GB pip/PyTorch install and the Visual C++ DLL class of errors.
- **Cost:** model files are ~6.5 GB (small) / ~11 GB (high) instead of 2.7 GB; the Python engine, SD 1.5 and the Labs video feature (AnimateDiff on SD 1.5) are retired until video returns on the new engine;
  Z-Image has **no built-in safety filter**, so OwnGen must add its own check before shipping (candidates: Apache-2.0 ViT NSFW classifiers such as Falconsai/nsfw_image_detection, AdamCodd/vit-base-nsfw-detector; verify dataset licences and accuracy first).
- **Risks:** stable-diffusion.cpp changes quickly (its README says CLI/API options change often) — pin one release and ship our own copy; Qwen3 text encoder and VAE are separate files; 4 GB speed is unmeasured.

## Verified here (Linux container, CPU only)
- Pinned files exist and match published SHA-256: `z_image_turbo-Q3_K.gguf`, `Qwen3-4B-Instruct-2507-Q4_K_M.gguf`, `ae.safetensors` (open copy at `Comfy-Org/Z-Image-Turbo`; the FLUX.1-schnell copy is login-gated).
- The recipe works end to end with the Linux build of the same release: fox prompt, 512×512, 8 steps, CPU → coherent, correct-anatomy picture (sample 176 s + VAE 23 s on 4 CPU cores).

## NOT verified
- Windows CUDA build on a real NVIDIA card; speed and VRAM on 4 GB / 6 GB / 8 GB cards; whether 1024×1024 fits on 4 GB; RAM needs (the 4 GB guides suggest 16 GB system RAM; the test laptop has 15.7 GB).
- Quality of Q3_K vs Q8_0 on real prompts (hands, faces, text). Mac (Metal) behaviour.
- Published speed figures (about 15–30 s per image on an RTX 4060/3060 class card) are community estimates, not measurements.

## Next steps
1. Run `tools/zimage-test-kit` on the 4 GB laptop and on an 8 GB+ card; collect `OwnGen-ImageTest-Results.zip`.
2. Go/no-go from the pictures and timings. If go: engine swap in OwnGen (sd-server or C API behind the existing worker interface), per-VRAM model tiers, NSFW check, setup downloads, tests, docs.
3. Later: Ming "HD" tier, video on the new engine, macOS build (see MAC_V2_PLAN.md).
