// Filesystem layout. In the shipped build everything lives next to OwnGen.exe:
//   OwnGen.exe, resources/app/ (this code), engine/ (stable-diffusion.cpp), models/, downloads/ (partial files)
const path = require("node:path");

function layout(env = process.env) {
  const root = env.OWNGEN_ROOT || path.dirname(process.execPath);
  const engine = path.join(root, "engine");
  return {
    root,
    engine,
    // OWNGEN_SD_SERVER points at a locally built sd-server for development (any OS); setup then skips the engine download.
    serverOverride: env.OWNGEN_SD_SERVER || null,
    server: env.OWNGEN_SD_SERVER || path.join(engine, "sd-server.exe"),
    engineMarker: path.join(engine, ".owngen-engine.json"),
    models: path.join(root, "models"),
    modelsMarker: path.join(root, "models", ".owngen-models.json"),
    downloads: path.join(root, "downloads"),
    manifest: env.OWNGEN_ENGINE_MANIFEST || path.join(__dirname, "..", "engine-manifest.json"),
    // Left behind by OwnGen 0.3 and older (Python engine) if a new version is extracted over an old one.
    legacy: ["runtime", "model", "video"].map((d) => path.join(root, d)),
  };
}

module.exports = { layout };
