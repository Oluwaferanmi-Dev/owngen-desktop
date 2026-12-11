import { useCallback, useEffect, useState } from "react";
import { api, unwrap, errText } from "./api";
import type { AppState, HistoryItem } from "./types";
import { Button, ConfirmButton, Notice, useToast } from "./ui";
import { Icon } from "./icons";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function HistoryView({ state, onUse, onCount, onCreate }:
  { state: AppState; onUse: (i: HistoryItem) => void; onCount: (n: number) => void; onCreate: () => void }) {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [full, setFull] = useState<{ id: string; src: string | null; error?: string } | null>(null);
  const toast = useToast();

  const load = useCallback(async () => {
    const list = await unwrap(api().history.list());
    setItems(list); onCount(list.length);
  }, [onCount]);
  useEffect(() => { void load(); }, [load]);

  const item = items?.find((i) => i.id === selected) || null;
  useEffect(() => {
    if (!item) { setFull(null); return; }
    let live = true;
    setFull({ id: item.id, src: null });
    if (item.missing) { setFull({ id: item.id, src: null, error: "This image file was moved or deleted." }); return; }
    unwrap(api().history.image(item.id)).then((src) => live && setFull({ id: item.id, src }), (e) => live && setFull({ id: item.id, src: null, error: errText(e) }));
    return () => { live = false; };
  }, [item?.id, item?.missing]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (okMsg: string, p: Promise<unknown>) => { try { await p; if (okMsg) toast.show(okMsg); } catch (e) { toast.show(errText(e)); } };
  const close = () => setSelected(null);

  if (!items) return <main className="center-page"><span className="spinner big" /></main>;
  if (items.length === 0) {
    return (
      <main className="center-page"><div className="empty">
        <div className="big-icon"><Icon name="history" size={30} /></div>
        <h2>No images yet</h2>
        <p className="muted">Images and videos you create are saved to {state.outputDir} and listed here.</p>
        <Button variant="primary" icon="sparkle" onClick={onCreate}>Create an image</Button>
      </div></main>
    );
  }
  return (
    <div className={`history ${item ? "has-detail" : ""}`}>
      <section className="history-main">
        <div className="toolbar">
          <h1>History <span className="muted">{items.length}</span></h1>
          <div className="actions">
            <Button icon="folder" onClick={() => void api().openFolder()}>Open folder</Button>
            <ConfirmButton label="Clear history" confirmLabel="Clear list (keeps files)" onConfirm={async () => { await api().history.clear(); setSelected(null); await load(); }} />
          </div>
        </div>
        <ul className="grid" aria-label="Generated images">
          {items.map((i) => (
            <li key={i.id}>
              <button type="button" className={`tile ${i.id === selected ? "on" : ""}`} onClick={() => setSelected(i.id)} aria-label={`Open image: ${i.prompt}`}>
                {i.missing ? <span className="tile-missing"><Icon name="alert" /> File moved</span>
                  : i.thumbSrc ? <img src={i.thumbSrc} alt="" loading="lazy" /> : <span className="tile-missing"><Icon name="image" /></span>}
                {i.kind === "video" && <span className="tile-badge" aria-label="Video"><Icon name="play" size={12} /> {Math.round((i.frames ?? 16) / (i.fps ?? 8))}s</span>}
                <span className="tile-cap">{i.prompt}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      {item && (
        <aside className="detail" aria-label="Image details">
          <div className="detail-head"><strong>Details</strong><Button variant="ghost" icon="x" aria-label="Close details" onClick={close} /></div>
          <div className="detail-img">
            {full?.src ? (item.kind === "video"
              ? <video src={full.src} autoPlay loop muted playsInline controls aria-label={item.prompt} />
              : <img src={full.src} alt={item.prompt} />) : full?.error ? <Notice kind="warn">{full.error}</Notice> : <span className="spinner big" />}
          </div>
          <p className="detail-prompt">{item.prompt}</p>
          <dl className="facts">
            <dt>Created</dt><dd>{when(item.createdAt)}</dd>
            <dt>Type</dt><dd>{item.kind === "video" ? `Video · ${item.frames && item.fps ? `${(item.frames / item.fps).toFixed(1)} s, ` : ""}${item.frames} frames${item.loop ? " · loop" : ""}` : "Image"}</dd>
            <dt>Size</dt><dd>{item.width}×{item.height}</dd>
            <dt>Style</dt><dd>{state.presets.styles[item.style]?.label ?? item.style}</dd>
            <dt>Model</dt><dd>{!item.model ? "Stable Diffusion 1.5 (older version)" : item.kind === "video" ? "Wan 2.2 5B (FastWan)" : "Z-Image-Turbo"}</dd>
            <dt>Steps</dt><dd>{item.steps}</dd>
            <dt>Seed</dt><dd>{item.seed}</dd>
            <dt>Time</dt><dd>{item.seconds.toFixed(1)}s</dd>
          </dl>
          <div className="actions stack">
            <Button variant="primary" icon="arrow" onClick={() => onUse(item)}>Use these settings</Button>
            <Button icon="download" disabled={item.missing} onClick={() => act("", api().history.saveAs(item.id))}>Save as…</Button>
            {item.kind !== "video" && <Button icon="copy" disabled={item.missing} onClick={() => act("Image copied", unwrap(api().history.copy(item.id)))}>Copy image</Button>}
            <Button icon="folder" onClick={() => act("", api().history.reveal(item.id))}>Show in folder</Button>
            <Button variant="ghost" icon="x" onClick={async () => { await act("Removed from history", api().history.remove(item.id, false)); close(); await load(); }}>Remove from history</Button>
            {!item.missing && <ConfirmButton label={item.kind === "video" ? "Delete video file" : "Delete image file"} confirmLabel="Move file to Recycle Bin" onConfirm={async () => { await act("Moved to Recycle Bin", api().history.remove(item.id, true)); close(); await load(); }} />}
          </div>
        </aside>
      )}
      {toast.node}
    </div>
  );
}
