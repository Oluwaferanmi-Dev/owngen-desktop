#!/usr/bin/env bash
# Builds OwnGen-Windows-x64.zip on Linux/macOS/CI: Electron + the app + onnxruntime-node (Windows x64 files only).
# The image engine (stable-diffusion.cpp, CUDA 12) and the model files are downloaded by the app on first run.
set -euo pipefail
export ONNXRUNTIME_NODE_INSTALL=skip   # the npm package already contains the Windows binaries; skip its optional Linux CUDA download
npm ci
npm run build
rm -rf out && mkdir -p out/resources/app cache
base=https://github.com/electron/electron/releases/download/v39.8.10
asset=electron-v39.8.10-win32-x64.zip
[ -f "cache/$asset" ] || curl -fsSL "$base/$asset" -o "cache/$asset"
curl -fsSL "$base/SHASUMS256.txt" -o cache/checksums
(cd cache && grep -F "$asset" checksums | sha256sum -c -)
unzip -qo "cache/$asset" -d out
mv out/electron.exe out/OwnGen.exe
rm -f out/resources/default_app.asar
app=out/resources/app
cp main.cjs preload.cjs package.json index.html studio.css studio.js engine-manifest.json license-config.json encoder.html encoder.js encoder-preload.cjs "$app/"
cp -r lib assets "$app/"
cp -r docs/user/. out/
cp THIRD_PARTY_NOTICES.md out/
# Content filter runtime: onnxruntime-node needs only onnxruntime-common at run time.
ort="$app/node_modules/onnxruntime-node"
mkdir -p "$ort/bin/napi-v6/win32" "$app/node_modules/onnxruntime-common/dist"
cp node_modules/onnxruntime-node/package.json "$ort/"
cp -r node_modules/onnxruntime-node/dist "$ort/"
cp -r node_modules/onnxruntime-node/bin/napi-v6/win32/x64 "$ort/bin/napi-v6/win32/"
cp node_modules/onnxruntime-common/package.json "$app/node_modules/onnxruntime-common/"
cp -r node_modules/onnxruntime-common/dist/cjs "$app/node_modules/onnxruntime-common/dist/"
find "$app/node_modules" -name "*.map" -delete
rm -f OwnGen-Windows-x64.zip
(cd out && zip -qr ../OwnGen-Windows-x64.zip .)
unzip -tq OwnGen-Windows-x64.zip
