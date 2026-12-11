# Third-party notices (summary — review with legal before release)

| Component | Licence | Notes |
|---|---|---|
| Electron 39 | MIT (+ Chromium licences, see LICENSES.chromium.html in the package) | |
| React / React DOM | MIT | |
| onnxruntime-node / onnxruntime-common 1.31.1 (Microsoft) | MIT | bundled (Windows x64 files, incl. DirectML.dll and dxcompiler.dll from the npm package); runs the content filter |
| stable-diffusion.cpp, release master-1218-1f84309 (leejet) | MIT | downloaded at setup from its GitHub release; the archive includes ggml (MIT) and licence texts for libwebp/libwebm (BSD-3-Clause), BoringSSL (OpenSSL/ISC), CUTLASS (BSD-3-Clause), kept in the `engine` folder |
| NVIDIA CUDA runtime and cuBLAS DLLs (cudart64_12, cublas64_12, cublasLt64_12) | NVIDIA CUDA EULA (redistributable files) | downloaded at setup from the same stable-diffusion.cpp release; confirm the EULA's redistribution terms (attribution, no modification) before selling |
| Z-Image-Turbo (Tongyi-MAI, Alibaba), GGUF by leejet/Z-Image-Turbo-GGUF | Apache-2.0 | downloaded at setup |
| Qwen3-4B-Instruct-2507 (Qwen, Alibaba), GGUF by unsloth | Apache-2.0 | downloaded at setup (text encoder) |
| FLUX VAE `ae.safetensors` (copy in Comfy-Org/Z-Image-Turbo) | Apache-2.0 | downloaded at setup; the same VAE is published with FLUX.1-schnell under Apache-2.0 |
| vit-base-nsfw-detector (AdamCodd), quantized ONNX | Apache-2.0 | downloaded at setup (content filter); fine-tuned from google/vit-base-patch16-384 (Apache-2.0). Training-data licence not stated: confirm before launch |
| Wan2.2-TI2V-5B (Wan-AI, Alibaba), GGUF Q4_K_M by QuantStack/Wan2.2-TI2V-5B-GGUF | Apache-2.0 | optional video pack, downloaded only when the user asks for it |
| FastWan2.2-TI2V-5B (FastVideo / Hao AI Lab), as a rank-128 LoRA extracted by hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF | Apache-2.0 | optional video pack (makes a clip in 3 steps) |
| UMT5-XXL encoder (Google), GGUF Q4_K_M by city96/umt5-xxl-encoder-gguf | Apache-2.0 | optional video pack (text encoder) |
| TAEHV `taew2_2` (madebyollin/taehv) | MIT | optional video pack (small, fast decoder for video frames); pinned to a GitHub commit |
| Real-ESRGAN x4plus (Xintao Wang et al.), `RealESRGAN_x4plus.pth` from the project's v0.1.0 GitHub release | BSD-3-Clause | optional picture enlarger (Enlarge 4×), downloaded only when the user asks for it; run by stable-diffusion.cpp's `sd-cli` |
| Anime Redmond Z-Image Turbo LoRA (artificialguybr) | Apache-2.0 | optional style ("Anime (detailed)"), downloaded only when the user chooses it; pinned to a commit |
| H.264 encoder used to save clips as MP4 (OpenH264 inside Electron/Chromium, or the PC's own hardware encoder through WebCodecs) | BSD-2-Clause (OpenH264); H.264 patents licensed through the Via LA AVC pool | not a separate download. AVC pool royalties are waived for the first 100,000 units a year; confirm with counsel before selling at scale |
| Microsoft Visual C++ Redistributable | Microsoft licence | **not bundled**; users install it from Microsoft if missing |
| Poppins, Inter, JetBrains Mono | SIL OFL 1.1 | licences in `assets/fonts/` |
| OwnGen logo/marks | OwnGen brand kit | |

Generated images and clips: the Apache-2.0 licences of Z-Image-Turbo and Wan 2.2 place no restriction on outputs; the user is responsible for how they use them.
