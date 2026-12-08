const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { downloadFile } = require("../lib/download.cjs");

const body = crypto.randomBytes(300_000);
const sha = crypto.createHash("sha256").update(body).digest("hex");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "og-dl-"));

function server(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler).listen(0, "127.0.0.1", () => resolve({ s, url: `http://127.0.0.1:${s.address().port}/f` }));
  });
}
const range = (req) => { const m = /bytes=(\d+)-/.exec(req.headers.range || ""); return m ? Number(m[1]) : 0; };

test("downloads and verifies a file", async () => {
  const { s, url } = await server((req, res) => res.end(body));
  const dest = path.join(tmp(), "a.bin");
  let total = 0;
  await downloadFile(url, dest, { size: body.length, sha256: sha, onBytes: (d) => (total += d) });
  s.close();
  assert.ok(fs.readFileSync(dest).equals(body));
  assert.equal(total, body.length);
  assert.equal(fs.existsSync(dest + ".part"), false);
});

test("resumes after a dropped connection without double-counting progress", async () => {
  let hits = 0;
  const { s, url } = await server((req, res) => {
    const from = range(req);
    hits++;
    res.writeHead(from ? 206 : 200, { "content-length": body.length - from });
    if (hits === 1) { res.write(body.subarray(0, 100_000)); setTimeout(() => res.destroy(), 20); return; }
    res.end(body.subarray(from));
  });
  const dest = path.join(tmp(), "a.bin");
  let total = 0;
  await downloadFile(url, dest, { size: body.length, sha256: sha, backoffMs: 10, onBytes: (d) => (total += d) });
  s.close();
  assert.ok(hits >= 2);
  assert.ok(fs.readFileSync(dest).equals(body));
  assert.equal(total, body.length);
});

test("resumes from an existing .part file left by an earlier run", async () => {
  const seen = [];
  const { s, url } = await server((req, res) => { seen.push(req.headers.range); const f = range(req); res.writeHead(206); res.end(body.subarray(f)); });
  const dir = tmp(), dest = path.join(dir, "a.bin");
  fs.writeFileSync(dest + ".part", body.subarray(0, 123_456));
  let total = 0;
  await downloadFile(url, dest, { size: body.length, sha256: sha, onBytes: (d) => (total += d) });
  s.close();
  assert.deepEqual(seen, ["bytes=123456-"]);
  assert.ok(fs.readFileSync(dest).equals(body));
  assert.equal(total, body.length);
});

test("a corrupted download is discarded and re-fetched", async () => {
  let hits = 0;
  const bad = Buffer.from(body); bad[10] ^= 0xff;
  const { s, url } = await server((req, res) => { hits++; res.end(hits === 1 ? bad : body); });
  const dest = path.join(tmp(), "a.bin");
  await downloadFile(url, dest, { size: body.length, sha256: sha, backoffMs: 10, onBytes() {} });
  s.close();
  assert.equal(hits, 2);
  assert.ok(fs.readFileSync(dest).equals(body));
});

test("gives up with a clear error after repeated failures", async () => {
  const { s, url } = await server((req, res) => { res.statusCode = 503; res.end(); });
  const dest = path.join(tmp(), "a.bin");
  await assert.rejects(downloadFile(url, dest, { size: 10, sha256: "x", retries: 2, backoffMs: 5, onBytes() {} }), /HTTP 503/);
  s.close();
});

test("404 fails immediately without retrying", async () => {
  let hits = 0;
  const { s, url } = await server((req, res) => { hits++; res.statusCode = 404; res.end(); });
  await assert.rejects(downloadFile(url, path.join(tmp(), "a"), { size: 10, sha256: "x", backoffMs: 5, onBytes() {} }), /HTTP 404/);
  s.close();
  assert.equal(hits, 1);
});

test("can be cancelled", async () => {
  const { s, url } = await server((req, res) => { res.writeHead(200); res.write(body.subarray(0, 1000)); /* never ends */ });
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 100);
  await assert.rejects(downloadFile(url, path.join(tmp(), "a"), { size: body.length, sha256: sha, signal: ac.signal, onBytes() {} }), /Cancelled/);
  s.closeAllConnections(); s.close();
});
