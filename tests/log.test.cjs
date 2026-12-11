const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("all() returns the previous log then the current one", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "og-log-"));
  fs.writeFileSync(path.join(dir, "owngen.log"), "x".repeat(1024 * 1024 + 1) + "\nold image line\n");
  const log = require("../lib/log.cjs");
  log.init(dir);                                   // over 1 MB: rotated to owngen.log.1
  assert.ok(fs.existsSync(path.join(dir, "owngen.log.1")));
  log.info("image: new image line");
  const all = log.all();
  assert.ok(all.indexOf("old image line") < all.indexOf("new image line"));
  assert.doesNotMatch(log.tail(1), /old image line/);
});
