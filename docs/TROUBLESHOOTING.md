# Troubleshooting

First step for any problem: in OwnGen use **Copy diagnostics** (shown on error screens) and send the text to support.
The log is at `%APPDATA%\OwnGen\logs\owngen.log` (it never contains your prompts).

| Message | What to do |
|---|---|
| No NVIDIA GPU found | OwnGen needs an NVIDIA GeForce card. Install the latest driver from nvidia.com, restart, choose **Check again**. Laptops: make sure OwnGen is not forced onto the integrated GPU. |
| Not enough GPU memory (< 4 GB) | The card is below the minimum. |
| Update your NVIDIA driver | Install driver 452.39 or newer (newest recommended). |
| Not enough free disk space | Setup needs ~10 GB free (about 6 GB downloaded). Free space or move the OwnGen folder to a bigger drive. |
| Could not reach the download server | Check internet/firewall/VPN and choose **Try again** — downloads resume where they stopped. |
| Windows is missing a component… | Install *Microsoft Visual C++ Redistributable (x64)* from microsoft.com, restart, **Try again**. |
| PyTorch cannot use your GPU | Update the NVIDIA driver, restart, run setup again. |
| Your GPU ran out of memory | Close games/video editors/browsers using the GPU, pick a smaller size or fewer steps. |
| The image engine took too long to start | Copy diagnostics and send them: the log now shows which startup step it reached (importing torch, CUDA, loading the model) and, if it got stuck, where. Restarting the PC and trying again rules out a stuck driver. |
| The image engine stopped unexpectedly | Usually a driver/memory fault. Update the driver and retry. |
| The model could not be loaded / files damaged | Use **Repair setup** (re-checks every file by hash). |
| Safety filter blocked this image | The model's built-in filter flagged the output. Reword the prompt. |
| I can't see the Video option | Video is a Labs feature and off by default: gear icon → Labs → turn on **Video generation**. |
| The video add-on is not installed / video model could not be loaded / video encoder is missing | Open the Video tab and choose **Repair** (or **Download add-on**). It re-checks and re-downloads only damaged files. |
| Video: your GPU ran out of memory | Video needs more memory than images. Close other GPU apps, choose the Small size and Quick quality. On 4 GB cards only the smaller sizes are offered. |
| Videos are very slow | Expected on 4–5 GB cards (low-memory mode moves parts of the model between RAM and GPU). Use Quick + Small. |
| Video plays on PC but not on my phone | Report it with the clip — OwnGen writes standard H.264 MP4, which should play everywhere. |
| Windows SmartScreen warns about OwnGen.exe | The preview build is unsigned. Choose *More info → Run anyway* only if you downloaded it from the official page. |

Moving or uninstalling: OwnGen is portable. Close it and delete its folder (and `%APPDATA%\OwnGen` for settings/history).
Your images stay in `Pictures\OwnGen`.
