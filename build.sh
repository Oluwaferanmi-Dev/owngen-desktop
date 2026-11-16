#!/usr/bin/env bash
set -euo pipefail
npm ci
npm run build
mkdir -p out/resources/app out/runtime cache
base=https://github.com/electron/electron/releases/download/v39.8.10
asset=electron-v39.8.10-win32-x64.zip
curl -fsSL "$base/$asset" -o "cache/$asset"
curl -fsSL "$base/SHASUMS256.txt" -o cache/checksums
(cd cache && grep -F "$asset" checksums | sha256sum -c -)
unzip -qo "cache/$asset" -d out
mv out/electron.exe out/OwnGen.exe
rm -f out/resources/default_app.asar
cp main.cjs preload.cjs package.json index.html studio.css studio.js engine.py out/resources/app/
curl -fsSL https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip -o cache/python.zip
unzip -qo cache/python.zip -d out/runtime
sed -i 's/^#import site/import site/' out/runtime/python311._pth
mkdir -p out/runtime/Lib/site-packages
python3 -m pip download --no-deps pip==25.0.1 -d cache
unzip -qo cache/pip-25.0.1-py3-none-any.whl -d out/runtime/Lib/site-packages
cp Setup.cmd download.py out/
(cd out && zip -qr ../OwnGen-Windows-x64.zip .)
unzip -tq OwnGen-Windows-x64.zip
