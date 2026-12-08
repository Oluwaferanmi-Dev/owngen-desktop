// Small JSON file store with atomic writes. Corrupt files are set aside, not lost.
const fs = require("node:fs");
const path = require("node:path");

function read(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") {
      try { fs.renameSync(file, file + ".corrupt-" + Date.now()); } catch {}
    }
    return fallback;
  }
}

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}

module.exports = { read, write };
