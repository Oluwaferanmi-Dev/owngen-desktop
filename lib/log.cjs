// Tiny append-only logger with size-based rotation. Never logs prompts.
const fs = require("node:fs");
const path = require("node:path");

let file = null;
const MAX = 1024 * 1024;

function init(dir) {
  fs.mkdirSync(dir, { recursive: true });
  file = path.join(dir, "owngen.log");
  try {
    if (fs.statSync(file).size > MAX) fs.renameSync(file, file + ".1");
  } catch {}
}

function write(level, msg) {
  const line = `${new Date().toISOString()} ${level} ${msg}\n`;
  if (file) {
    try { fs.appendFileSync(file, line); } catch {}
  }
  if (process.env.OWNGEN_LOG_STDERR) process.stderr.write(line);
}

function tail(lines = 60) {
  if (!file) return "";
  try { return fs.readFileSync(file, "utf8").split("\n").slice(-lines).join("\n"); } catch { return ""; }
}

// Everything kept: the previous (rotated) log, then the current one.
function all() {
  if (!file) return "";
  const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
  return read(file + ".1") + read(file);
}

module.exports = {
  init, tail, all,
  info: (m) => write("INFO", m),
  warn: (m) => write("WARN", m),
  error: (m) => write("ERROR", m),
  get file() { return file; },
};
