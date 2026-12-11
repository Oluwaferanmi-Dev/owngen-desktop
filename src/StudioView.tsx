import { useEffect, useRef, useState } from "react";
import { api, unwrap, errCode, errText } from "./api";
import type { AppState, EngineStatus, Form, GenEvent, HistoryItem, Mode, SourcePicture } from "./types";
import { useExtras, mb } from "./extras";
import { Button, Notice, Progress, Segmented, useToast } from "./ui";
import { Icon } from "./icons";

type Result = { item: HistoryItem; src: string };
type Failure = { code: string; message: string };
const REPAIRABLE = new Set(["model_invalid", "engine_missing", "engine_missing_dll", "safety_unavailable", "not_ready"]);
const HINTS: Record<string, string> = {
  out_of_memory: "Close other apps that use the GPU (games, video editors, browsers with hardware acceleration), or choose a smaller size.",
  worker_crashed: "If this keeps happening, update your NVIDIA driver and restart your PC.",
  generation_failed: "Try again. If it keeps failing, copy diagnostics and send them to support.",
  startup_timeout: "Restart OwnGen and try again.",
};
const VIDEO_HINTS: Record<string, string> = {
  ...HINTS,
  out_of_memory: "Try the 2 sec length, and close other apps that use the GPU (games, video editors, browsers with hardware acceleration).",
  encode_failed: "The clip was made but could not be saved. Copy diagnostics and send them to support.",
};
const STEP_SLIDER = { min: 4, max: 20 };
const gb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

export function StudioView({ state, form, setForm, engine, onGenerated, onRepair, onRefresh, hidden, source, setSource }:
  { state: AppState; form: Form; setForm: (f: Form) => void; engine: EngineStatus | null; hidden: boolean;
    source: SourcePicture | null; setSource: (s: SourcePicture | null) => void;
    onGenerated: (r: Result) => void; onRepair: () => void; onRefresh: () => Promise<void> | void }) {
  const { presets, hardware, video, extras: addons } = state;
  const extras = useExtras(onRefresh);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [working, setWorking] = useState<"make" | "enlarge">("make");
  const limits = hardware.limits;
  const mode: Mode = form.mode;
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [ev, setEv] = useState<GenEvent | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [results, setResults] = useState<Record<Mode, Result | null>>({ image: null, video: null });
  const [errors, setErrors] = useState<Record<Mode, Failure | null>>({ image: null, video: null });
  const [copiedDiag, setCopiedDiag] = useState(false);
  // Video pack download: progress while it runs, the error if it failed.
  const [pack, setPack] = useState<{ fraction: number; detail: string } | null>(video.installing ? { fraction: 0, detail: "Downloading…" } : null);
  const [packError, setPackError] = useState<string | null>(null);
  const toast = useToast();
  const startedAt = useRef(0);
  const result = results[mode], error = errors[mode];
  const loraStyle = (k: string) => addons.styles.find((x) => x.key === k);

  useEffect(() => api().onGeneration(setEv), []);
  useEffect(() => api().onVideoPack((e) => {
    if (e.type === "progress") setPack({ fraction: e.fraction, detail: e.detail });
    else if (e.type === "complete") { setPack(null); setPackError(null); toast.show("Video pack ready"); void onRefresh(); }
    else { setPack(null); if (e.code === "cancelled") toast.show("Download paused. Your progress is saved."); else setPackError(e.message); void onRefresh(); }
  }), [onRefresh]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt.current) / 1000)), 500);
    return () => clearInterval(t);
  }, [busy]);

  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const videoReady = video.ok && video.installed && !pack;
  const canGenerate = !busy && form.prompt.trim().length > 0 && (mode === "image" || videoReady);

  async function generate() {
    if (!canGenerate) return;
    const m = mode;
    setBusy(true); setCancelling(false); setErrors((x) => ({ ...x, [m]: null })); setEv(null); setElapsed(0);
    startedAt.current = Date.now();
    setWorking("make");
    try {
      // Style models and starting pictures are for images only.
      const r = await unwrap(m === "video" ? api().video.generate({ ...form, style: loraStyle(form.style) ? "none" : form.style }) : api().generate({ ...form, source: source?.id ?? null }));
      setResults((x) => ({ ...x, [m]: r })); onGenerated(r);
    } catch (e) {
      if (errCode(e) === "cancelled") toast.show("Generation cancelled");
      else setErrors((x) => ({ ...x, [m]: { code: errCode(e), message: errText(e) } }));
    } finally { setBusy(false); setEv(null); }
  }
  async function cancel() { setCancelling(true); await (working === "enlarge" ? api().upscale.cancel() : api().cancelGeneration()); }

  // Picks the size whose shape is closest to the starting picture's.
  function matchSize(src: SourcePicture) {
    const r = src.width / src.height;
    const best = limits.sizes.reduce((a, b) => (Math.abs(Math.log(presets.sizes[b].width / presets.sizes[b].height / r)) < Math.abs(Math.log(presets.sizes[a].width / presets.sizes[a].height / r)) ? b : a));
    set({ size: best });
  }
  async function chooseSource() {
    setSourceError(null);
    try { const s = await unwrap(api().source.pick()); if (s) { setSource(s); matchSize(s); } } catch (e) { setSourceError(errText(e)); }
  }
  async function useAsSource(id: string) {
    setSourceError(null);
    try { const s = await unwrap(api().source.fromHistory(id)); setSource(s); matchSize(s); set({ mode: "image" }); toast.show("Starting picture set"); } catch (e) { toast.show(errText(e)); }
  }
  async function removeSource() { setSource(null); await api().source.clear(); }
  // A style model (LoRA) is downloaded the first time it is chosen.
  async function pickStyle(k: string) {
    const x = loraStyle(k);
    if (!x || x.installed) { set({ style: k }); return; }
    try { await extras.ensure(x); set({ style: k }); toast.show(`${x.label} style ready`); } catch (e) { toast.show((e as Error).message); }
  }
  // Makes a picture four times larger; the enlarger is downloaded first if needed.
  async function enlarge(item: HistoryItem) {
    const u = addons.upscale;
    if (!u || busy) return;
    try { await extras.ensure(u); } catch (e) { toast.show((e as Error).message); return; }
    setBusy(true); setWorking("enlarge"); setCancelling(false); setErrors((x) => ({ ...x, image: null })); setEv(null); setElapsed(0);
    startedAt.current = Date.now();
    try {
      const r = await unwrap(api().upscale.start(item.id));
      setResults((x) => ({ ...x, image: r })); onGenerated(r); toast.show(`Enlarged to ${r.item.width}×${r.item.height}`);
    } catch (e) {
      if (errCode(e) === "cancelled") toast.show("Cancelled");
      else setErrors((x) => ({ ...x, image: { code: errCode(e), message: errText(e) } }));
    } finally { setBusy(false); setEv(null); }
  }
  async function installVideo() {
    setPackError(null);
    setPack({ fraction: 0, detail: "Starting the download…" });
    try { await unwrap(api().video.install()); } catch (e) { setPack(null); setPackError(errText(e)); }
  }

  const act = async (label: string, p: Promise<unknown>) => { try { await p; if (label) toast.show(label); } catch (e) { toast.show(errText(e)); } };

  const v = mode === "video";
  const stage = ev?.stage;
  const stageText = cancelling ? "Cancelling…"
    : stage === "upscaling" ? (ev?.event === "progress" ? `Enlarging · part ${ev.step} of ${ev.total}` : "Getting ready to enlarge…")
    : stage === "loading" ? (v ? "Loading the video model — the first clip takes a few minutes…" : "Loading the model — the first image takes longer…")
    : stage === "preparing" ? "Reading your prompt…"
    : stage === "generating" && ev?.event === "progress" ? (v ? `Drawing the clip · step ${ev.step} of ${ev.total}` : `Step ${ev.step} of ${ev.total}`)
    : stage === "generating" ? (v ? "Drawing the clip…" : "Generating…")
    : stage === "finishing" ? (v ? "Finishing the frames…" : "Finishing…")
    : stage === "checking" ? (v ? "Checking the clip…" : "Almost done…")
    : stage === "saving" ? "Saving as MP4…"
    : v ? "Starting the video engine…" : "Starting…";
  const fraction = ev?.event === "progress" && ev.total > 0 ? ev.step / ev.total : null;
  const quality = presets.quality[form.quality];
  const length = presets.video.lengths[form.videoLength];
  const hints = v ? VIDEO_HINTS : HINTS;
  const partial = video.downloadBytes > 0 && video.downloadBytes < video.totalBytes;

  const videoPanel = !video.ok ? (
    <div className="addon">
      <div className="big-icon"><Icon name="film" size={30} /></div>
      <h2>Video isn’t available on this PC</h2>
      <p className="muted">{video.reason}</p>
      <Button variant="secondary" icon="image" onClick={() => set({ mode: "image" })}>Make images instead</Button>
    </div>
  ) : !video.installed || pack ? (
    <div className="addon">
      <div className="big-icon"><Icon name="film" size={30} /></div>
      <h2>Make short videos from text <span className="labs-tag">Beta</span></h2>
      <p className="muted">Video uses its own model (Wan 2.2 with FastWan). It is a one-time download of {gb(video.downloadBytes || video.totalBytes)} and stays on your PC.
        Clips are 2 or 5 seconds long, without sound.</p>
      {pack ? (
        <div className="addon-progress">
          <Progress value={pack.fraction} label="Video pack download" />
          <span className="muted small">{pack.detail}</span>
          <Button variant="secondary" icon="x" onClick={() => void api().video.cancel()}>Pause download</Button>
        </div>
      ) : <Button variant="primary" icon="download" onClick={installVideo}>{partial ? `Resume download (${gb(video.downloadBytes)} left)` : `Download video pack (${gb(video.totalBytes)})`}</Button>}
      {packError && <Notice kind="error">{packError}</Notice>}
    </div>
  ) : null;

  return (
    <div className="studio" hidden={hidden}>
      <form className="controls" onSubmit={(e) => { e.preventDefault(); void generate(); }}>
        <div className="controls-scroll">
          <div className="mode-switch">
            <Segmented<Mode> label="Make" value={mode} onChange={(m) => set({ mode: m })}
              options={[{ value: "image", label: <><Icon name="image" size={16} /> Image</>, disabled: busy },
                { value: "video", label: <><Icon name="film" size={16} /> Video</>, disabled: busy }]} />
          </div>

          <label className="field-label" htmlFor="prompt">Prompt <span className="count">{form.prompt.length}/1500</span></label>
          <textarea id="prompt" maxLength={1500} value={form.prompt} rows={4} disabled={busy}
            onChange={(e) => set({ prompt: e.target.value })}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void generate(); } }}
            placeholder={v ? "A fox trotting through falling snow, slow camera pan…" : "Warm evening light on a Lagos street, market stalls, golden hour…"} />

          <div className="field-label">Style</div>
          <div className="chips" role="radiogroup" aria-label="Style">
            {Object.entries(presets.styles).map(([k, s]) => (
              <button key={k} type="button" role="radio" aria-checked={form.style === k} className={form.style === k ? "chip on" : "chip"} disabled={busy} onClick={() => set({ style: k })}>{s.label}</button>
            ))}
            {!v && addons.styles.map((x) => (
              <button key={x.key} type="button" role="radio" aria-checked={form.style === x.key} className={form.style === x.key ? "chip on" : "chip"} disabled={busy || !!extras.progress}
                title={x.installed ? undefined : `Download this style (${mb(x.totalBytes)})`} onClick={() => void pickStyle(x.key)}>
                {x.label}{!x.installed && <> <Icon name="download" size={12} /></>}
              </button>
            ))}
          </div>
          {extras.progress?.id.startsWith("style:") && (
            <div className="addon-progress">
              <Progress value={extras.progress.fraction} label="Style download" />
              <span className="muted small">{extras.progress.detail}</span>
              <Button variant="ghost" icon="x" onClick={extras.cancel}>Pause download</Button>
            </div>
          )}
          {!v && addons.styles.some((x) => !x.installed) && <p className="hint">Styles with a <Icon name="download" size={12} /> arrive as a small one-time download.</p>}

          {!v && (
            <>
              <div className="field-label">Starting picture <span className="count">optional</span></div>
              {source ? (
                <>
                  <div className="source">
                    <img src={source.thumb} alt="" />
                    <div><strong title={source.name}>{source.name}</strong><small>{source.width}×{source.height}</small></div>
                    <Button variant="ghost" icon="x" aria-label="Remove starting picture" title="Remove" disabled={busy} onClick={() => void removeSource()} />
                  </div>
                  <label className="range"><span>How much to change <b>{form.strength < 0.45 ? "Light" : form.strength < 0.75 ? "Balanced" : "Mostly new"}</b></span>
                    <input type="range" aria-label="How much to change" min={presets.strength.min} max={presets.strength.max} step={0.05} value={form.strength} disabled={busy}
                      onChange={(e) => set({ strength: +e.target.value })} /></label>
                  <p className="hint">The prompt describes what the new picture should show. Low keeps more of your picture; high follows the prompt more.</p>
                </>
              ) : <Button icon="image" disabled={busy} onClick={() => void chooseSource()}>Choose a picture…</Button>}
              {sourceError && <Notice kind="error">{sourceError}</Notice>}
              <p className="hint">Only use pictures you have the right to use. The safety filter checks the starting picture and the result. Don’t make pictures of real people without their permission.</p>
            </>
          )}

          {v ? (
            <>
              <div className="field-label">Length</div>
              <Segmented label="Length" value={form.videoLength} onChange={(l) => set({ videoLength: l })}
                options={Object.entries(presets.video.lengths).map(([k, l]) => ({ value: k, label: l.label, disabled: busy }))} />
              <p className="hint">{length ? `${length.frames} frames · no sound` : ""}{form.videoLength === "long" ? " · takes several times longer than 2 sec" : ""}</p>

              <div className="field-label">Size</div>
              <div className="sizes" role="radiogroup" aria-label="Video size">
                {Object.entries(presets.video.sizes).map(([k, sz]) => {
                  const r = sz.width / sz.height;
                  return (
                    <button key={k} type="button" role="radio" aria-checked={form.videoSize === k} disabled={busy}
                      className={form.videoSize === k ? "size on" : "size"} onClick={() => set({ videoSize: k })}>
                      <span className="glyph" style={{ width: r >= 1 ? 26 : 26 * r, height: r >= 1 ? 26 / r : 26 }} />
                      <span>{sz.label}</span><small>{sz.width}×{sz.height}</small>
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <>
              <div className="field-label">Quality</div>
              <Segmented label="Quality" value={form.quality}
                onChange={(q) => set({ quality: q, steps: presets.quality[q].steps })}
                options={Object.entries(presets.quality).map(([k, q]) => ({ value: k, label: q.label, disabled: busy }))} />
              <p className="hint">{quality ? `${form.steps} steps` : `Custom: ${form.steps} steps`}{limits.tier === "low" ? " · low-memory mode: smaller sizes, slower" : ""}</p>

              <div className="field-label">Size</div>
              <div className="sizes" role="radiogroup" aria-label="Size">
                {limits.sizes.map((k) => {
                  const sz = presets.sizes[k];
                  const r = sz.width / sz.height;
                  return (
                    <button key={k} type="button" role="radio" aria-checked={form.size === k} disabled={busy}
                      className={form.size === k ? "size on" : "size"} onClick={() => set({ size: k })}>
                      <span className="glyph" style={{ width: r >= 1 ? 26 : 26 * r, height: r >= 1 ? 26 / r : 26 }} />
                      <span>{sz.label}</span><small>{sz.width}×{sz.height}</small>
                    </button>
                  );
                })}
              </div>
            </>
          )}

          <details className="advanced">
            <summary><Icon name="sliders" size={16} /> Advanced</summary>
            {!v && (
              <>
                <label className="range"><span>Steps <b>{form.steps}</b></span>
                  <input type="range" min={STEP_SLIDER.min} max={STEP_SLIDER.max} value={form.steps} disabled={busy} onChange={(e) => set({ steps: +e.target.value, quality: "custom" })} /></label>
                <p className="hint">{limits.tier === "low"
                  ? "On the Lite pack, about 12 steps get bodies and hands right more often. Fewer steps are faster."
                  : "This model is tuned for about 8 steps. More steps add a little detail and take longer."}</p>
              </>
            )}
            <label className="field-label" htmlFor="seed">Seed</label>
            <div className="seed">
              <input id="seed" inputMode="numeric" placeholder="Random each time" value={form.seed ?? ""} disabled={busy}
                onChange={(e) => { const val = e.target.value.replace(/\D/g, "").slice(0, 10); set({ seed: val === "" ? null : Math.min(+val, 4294967295) }); }} />
              <Button icon="dice" aria-label="Use a random seed" title="Use a random seed" disabled={busy || form.seed === null} onClick={() => set({ seed: null })} />
            </div>
            <Button variant="ghost" icon="refresh" disabled={busy} onClick={() => {
              if (v) { set({ seed: null }); return; }
              const q = presets.quality[limits.defaultQuality] ? limits.defaultQuality : "balanced";
              set({ quality: q, steps: presets.quality[q].steps, seed: null });
            }}>Reset advanced</Button>
          </details>
        </div>
        <div className="controls-foot">
          {busy
            ? <Button variant="secondary" icon="x" className="wide" disabled={cancelling} onClick={cancel}>{cancelling ? "Cancelling…" : "Cancel"}</Button>
            : <Button variant="primary" icon={v ? "film" : "sparkle"} className="wide" type="submit" disabled={!canGenerate}>{v ? "Generate video" : "Generate"}</Button>}
          <span className="hint center">Ctrl + Enter</span>
        </div>
      </form>

      <section className="stage" aria-live="polite">
        {!busy && extras.progress?.id === "upscale" && (
          <div className="addon-progress">
            <strong>Downloading the picture enlarger</strong>
            <Progress value={extras.progress.fraction} label="Enlarger download" />
            <span className="muted small">{extras.progress.detail}</span>
            <Button variant="ghost" icon="x" onClick={extras.cancel}>Pause download</Button>
          </div>
        )}
        {busy ? (
          <div className="generating">
            <span className="spinner big" />
            <strong>{stageText}</strong>
            <Progress value={stage === "generating" || stage === "loading" || stage === "upscaling" ? fraction : null} label="Generation progress" />
            <span className="muted">{elapsed}s · {working === "enlarge" ? "Enlarging on your GPU. Large pictures can take a minute or two." : "Generating on your GPU, nothing leaves your PC"}</span>
          </div>
        ) : v && videoPanel ? videoPanel
        : result ? (
          <figure className="result">
            {result.item.kind === "video"
              ? <video src={result.src} autoPlay loop muted playsInline controls aria-label={result.item.prompt} />
              : <img src={result.src} alt={result.item.prompt} />}
            <figcaption>
              <span className="muted">{result.item.width}×{result.item.height}{result.item.upscaler ? " · enlarged" : ""}{result.item.kind === "video" && result.item.frames && result.item.fps ? ` · ${(result.item.frames / result.item.fps).toFixed(1)} s clip` : ""} · seed {result.item.seed} · {result.item.seconds.toFixed(1)}s</span>
              <div className="actions">
                <Button icon="download" onClick={() => act("", api().history.saveAs(result.item.id))}>Save as…</Button>
                {result.item.kind !== "video" && <Button icon="copy" onClick={() => act("Image copied", unwrap(api().history.copy(result.item.id)))}>Copy</Button>}
                {result.item.kind !== "video" && addons.upscale && <Button icon="sparkle" title="Make this picture four times larger" onClick={() => void enlarge(result.item)}>{addons.upscale.installed ? "Enlarge 4×" : `Enlarge 4× (${mb(addons.upscale.totalBytes)} download)`}</Button>}
                {result.item.kind !== "video" && <Button icon="image" title="Use this picture as the starting point for a new one" onClick={() => void useAsSource(result.item.id)}>Use as starting picture</Button>}
                <Button icon="folder" onClick={() => act("", api().history.reveal(result.item.id))}>Show in folder</Button>
                <Button icon="lock" title="Keep this seed to reproduce the result" onClick={() => { set({ seed: result.item.seed }); toast.show(`Seed ${result.item.seed} locked`); }}>Use seed</Button>
              </div>
            </figcaption>
          </figure>
        ) : (
          <div className="empty">
            <div className="big-icon"><Icon name={v ? "film" : "image"} size={30} /></div>
            <h2>{v ? "Your video will appear here" : "Your image will appear here"}</h2>
            <p className="muted">{v
              ? "Describe a scene with some movement. The first clip loads the video model, which takes a few minutes. Clips are saved as MP4, without sound."
              : engine?.status === "error" ? engine.message : engine?.status === "ready" ? "Describe what you want to see. The first image loads the model, which takes a little longer." : "Describe what you want to see. The first image loads the model, which can take a minute."}</p>
          </div>
        )}
        {error && !busy && (
          <div className="stage-error">
            <Notice kind="error"><strong>{error.message}</strong>{hints[error.code] && <div className="muted">{hints[error.code]}</div>}</Notice>
            <div className="row">
              {error.code === "engine_missing_dll" && <Button variant="primary" icon="download" onClick={() => void api().openLink("vcRedist")}>Get Visual C++ from Microsoft</Button>}
              {REPAIRABLE.has(error.code) && <Button variant={error.code === "engine_missing_dll" ? "secondary" : "primary"} icon="refresh" onClick={onRepair}>Repair setup</Button>}
              <Button variant="ghost" icon="copy" onClick={async () => { await api().copyDiagnostics(); setCopiedDiag(true); }}>{copiedDiag ? "Copied" : "Copy diagnostics"}</Button>
            </div>
          </div>
        )}
        {hardware.warnings.length > 0 && !busy && !result && !error && !(v && videoPanel) && hardware.warnings.map((w) => <Notice key={w} kind="warn">{w}</Notice>)}
      </section>
      {toast.node}
    </div>
  );
}
