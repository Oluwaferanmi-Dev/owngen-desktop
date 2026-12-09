// Filesystem layout. In the shipped build everything lives next to OwnGen.exe:
//   OwnGen.exe, runtime/ (embedded Python + libs), model/, resources/app/
const path = require("node:path");

function layout(env = process.env) {
  const root = env.OWNGEN_ROOT || path.dirname(process.execPath);
  const isWin = process.platform === "win32";
  return {
    root,
    runtime: path.join(root, "runtime"),
    python: env.OWNGEN_PYTHON || path.join(root, "runtime", isWin ? "python.exe" : "bin/python3"),
    model: path.join(root, "model"),
    librariesMarker: path.join(root, "runtime", ".owngen-libs.json"),
    modelMarker: path.join(root, "model", ".owngen-model.json"),
    video: path.join(root, "video"),
    videoMarker: path.join(root, "video", ".owngen-video.json"),
    videoManifest: env.OWNGEN_VIDEO_MANIFEST || path.join(__dirname, "..", "video-manifest.json"),
    engine: path.join(__dirname, "..", "engine.py"),
    manifest: env.OWNGEN_MANIFEST || path.join(__dirname, "..", "model-manifest.json"),
  };
}

module.exports = { layout };
