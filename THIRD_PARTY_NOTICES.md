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
| Microsoft Visual C++ Redistributable | Microsoft licence | **not bundled**; users install it from Microsoft if missing |
| Poppins, Inter, JetBrains Mono | SIL OFL 1.1 | licences in `assets/fonts/` |
| OwnGen logo/marks | OwnGen brand kit | |

Generated images: Z-Image-Turbo's Apache-2.0 licence places no restriction on outputs; the user is responsible for how they use them.
