# Troubleshooting

First step for any problem: in OwnGen use **Copy diagnostics** (shown on error screens and in Settings) and send the text to support.
The log is at `%APPDATA%\OwnGen\logs\owngen.log` (it never contains your prompts).

| Message | What to do |
|---|---|
| No NVIDIA GPU found | OwnGen needs an NVIDIA GeForce card. Install the latest driver from nvidia.com, restart, choose **Check again**. Laptops: make sure OwnGen is not forced onto the integrated GPU. |
| Not enough GPU memory (< 4 GB) | The card is below the minimum. |
| Update your NVIDIA driver | The engine uses CUDA 12: install driver 527.41 or newer (the newest is recommended; a warning appears below 570). |
| OwnGen needs the Microsoft Visual C++ Redistributable | Click **Download from Microsoft** (or get "vc_redist.x64.exe" from microsoft.com), install it, restart if asked, then **Try again**. |
| The image engine could not start because a Windows file is missing | Same fix: install the Visual C++ Redistributable (x64). If it persists, **Repair setup**. |
| Not enough free disk space | Setup needs room for the engine (~2.4 GB while unpacking) plus your model pack (6–11 GB) and 1 GB spare. Free space or move the OwnGen folder to a bigger drive. |
| Download failed / could not reach the server | Check internet/firewall/VPN and choose **Try again** — downloads resume where they stopped. The engine comes from github.com, the model files from huggingface.co. |
| The engine download could not be unpacked | Choose **Try again**; the damaged archive is downloaded again. If it repeats, an antivirus may be blocking DLL files: allow the OwnGen folder. |
| Your GPU ran out of memory | Close games/video editors/browsers using the GPU and pick a smaller size. |
| The image engine cannot use your GPU | Install the latest NVIDIA driver, restart, try again. |
| The image engine took too long to start / stopped while starting | Copy diagnostics and send them: they include the engine's last output lines. |
| The image engine stopped unexpectedly | Usually a driver or memory fault. Update the driver and try again; the next image starts a fresh engine. |
| The model files could not be loaded | **Repair setup** (re-checks every file by SHA-256 and re-downloads damaged ones). |
| The content filter could not start | **Repair setup**. If it repeats, install the Visual C++ Redistributable and send diagnostics. |
| The safety filter blocked this image | OwnGen's adult-content check flagged it, so it was not shown or saved. Reword the prompt. Report clear false positives (with the prompt) so the threshold can be tuned. |
| The first image is slow | The first image after starting OwnGen loads the model from disk into memory (shown as "Loading the model"). Later images skip this. |
| Windows SmartScreen warns about OwnGen.exe | The preview build is unsigned. Choose *More info → Run anyway* only if you downloaded it from the official page. |
| Windows Firewall asks about OwnGen or sd-server | The engine only listens on this PC (127.0.0.1). You can choose **Cancel/Don't allow**; generation still works. |

Moving or uninstalling: OwnGen is portable. Close it and delete its folder (and `%APPDATA%\OwnGen` for settings/history).
Your images stay in `Pictures\OwnGen`. If you extracted 0.4 over 0.3, the old `runtime`, `model` and `video` folders are no longer
used and can be deleted (about 8 GB).
