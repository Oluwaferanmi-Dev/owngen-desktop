// Generation history: metadata in JSON, thumbnails on disk, originals in Pictures\OwnGen.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const store = require("./store.cjs");

const MAX_ENTRIES = 1000;

function create({ file, thumbDir, makeThumb }) {
  let items = store.read(file, []);
  if (!Array.isArray(items)) items = [];
  const save = () => store.write(file, items);

  return {
    async add(entry) {
      const id = crypto.randomUUID();
      const thumb = path.join(thumbDir, id + ".jpg");
      let thumbOk = false;
      try { fs.mkdirSync(thumbDir, { recursive: true }); await makeThumb(entry.poster || entry.file, thumb); thumbOk = true; } catch {}
      const item = { ...entry, id, thumb: thumbOk ? thumb : null, createdAt: new Date().toISOString() };
      items.unshift(item);
      for (const old of items.splice(MAX_ENTRIES)) if (old.thumb) fs.rmSync(old.thumb, { force: true });
      save();
      return item;
    },
    list() {
      return items.map((i) => ({ ...i, missing: !fs.existsSync(i.file) }));
    },
    get(id) { return items.find((i) => i.id === id) || null; },
    remove(id) {
      const i = items.findIndex((x) => x.id === id);
      if (i < 0) return null;
      const [item] = items.splice(i, 1);
      if (item.thumb) fs.rmSync(item.thumb, { force: true });
      if (item.poster) fs.rmSync(item.poster, { force: true });
      save();
      return item;
    },
    clear() {
      for (const i of items) { if (i.thumb) fs.rmSync(i.thumb, { force: true }); if (i.poster) fs.rmSync(i.poster, { force: true }); }
      items = [];
      save();
    },
  };
}

module.exports = { create };
