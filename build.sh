#!/usr/bin/env bash
# Builds OwnGen-Windows-x64.zip on Linux/macOS/CI: Electron + embedded Python 3.11 + app files.
# GPU libraries and the model are downloaded by the app on first run.
set -euo pipefail
npm ci
npm run build
rm -rf out && mkdir -p out/resources/app out/runtime cache
base=https://github.com/electron/electron/releases/download/v39.8.10
asset=electron-v39.8.10-win32-x64.zip
[ -f "cache/$asset" ] || curl -fsSL "$base/$asset" -o "cache/$asset"
curl -fsSL "$base/SHASUMS256.txt" -o cache/checksums
(cd cache && grep -F "$asset" checksums | sha256sum -c -)
unzip -qo "cache/$asset" -d out
mv out/electron.exe out/OwnGen.exe
rm -f out/resources/default_app.asar
cp main.cjs preload.cjs package.json index.html studio.css studio.js engine.py model-manifest.json video-manifest.json out/resources/app/
cp -r lib assets out/resources/app/
cp -r docs/user/. out/
py=python-3.11.9-embed-amd64.zip
[ -f "cache/$py" ] || curl -fsSL "https://www.python.org/ftp/python/3.11.9/$py" -o "cache/$py"
echo "009d6bf7e3b2ddca3d784fa09f90fe54336d5b60f0e0f305c37f400bf83cfd3b  cache/$py" | sha256sum -c -   # computed from the python.org download on 2026-12-08
unzip -qo "cache/$py" -d out/runtime
sed -i 's/^#import site/import site/' out/runtime/python311._pth
mkdir -p out/runtime/Lib/site-packages
python3 -m pip download --no-deps pip==25.0.1 -d cache
unzip -qo cache/pip-25.0.1-py3-none-any.whl -d out/runtime/Lib/site-packages
rm -f OwnGen-Windows-x64.zip
(cd out && zip -qr ../OwnGen-Windows-x64.zip .)
unzip -tq OwnGen-Windows-x64.zip
