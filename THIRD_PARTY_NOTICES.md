# Third-party notices (summary — review with legal before release)

| Component | Licence | Notes |
|---|---|---|
| Electron 39 | MIT (+ Chromium licences, see LICENSES.chromium.html in the package) | |
| React / React DOM | MIT | |
| Python 3.11 (embedded) | PSF License | |
| PyTorch, torchvision | BSD-3-Clause | downloaded at setup |
| diffusers, transformers, accelerate, huggingface_hub | Apache-2.0 | downloaded at setup |
| safetensors, numpy, Pillow | Apache-2.0 / BSD / HPND | downloaded at setup |
| Stable Diffusion v1.5 weights (incl. safety checker) | CreativeML OpenRAIL-M | Use-based restrictions apply and must be passed on to users; the setup screen links the licence. Confirm redistribution/commercial terms before selling. |
| imageio-ffmpeg 0.8.2 (video add-on) | BSD-2-Clause | downloaded with the video add-on. **Bundles an ffmpeg binary built with libx264 (GPL) — and H.264 is patent-encumbered.** Confirm GPL obligations (offer of source) and H.264 licensing before selling video, or switch to a LGPL build / royalty-free codec. |
| AnimateDiff motion adapter v1-5-3 (`guoyww/animatediff-motion-adapter-v1-5-3`, pinned revision) | **To be confirmed** | downloaded with the video add-on. The model card does not state a licence clearly; the AnimateDiff code is Apache-2.0. Confirm the weights' terms (and that SD 1.5's OpenRAIL-M terms cover generated video) before commercial use. |
| Poppins, Inter, JetBrains Mono | SIL OFL 1.1 | licences in `assets/fonts/` |
| OwnGen logo/marks | OwnGen brand kit | |
