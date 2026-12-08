import { useEffect, useRef, useState } from "react";
import { api, unwrap, errCode, errText } from "./api";
import type { AppState, EngineStatus, Form, GenEvent, HistoryItem } from "./types";
import { Button, Notice, Progress, Segmented, useToast } from "./ui";
import { Icon } from "./icons";

type Result = { item: HistoryItem; src: string };
const REPAIRABLE = new Set(["model_missing", "model_invalid", "libs_missing", "cuda_unavailable", "runtime_missing"]);
const HINTS: Record<string, string> = {
  out_of_memory: "Close other apps that use the GPU (games, video editors, browsers with hardware acceleration), or choose a smaller size or fewer steps.",
  worker_crashed: "If this keeps happening, update your NVIDIA driver and restart your PC.",
  too_large: "Pick a smaller size.",
};

export function StudioView({ state, form, setForm, engine, onGenerated, onRepair, hidden }:
  { state: AppState; form: Form; setForm: (f: Form) => void; engine: EngineStatus | null; hidden: boolean;
    onGenerated: (r: Result) => void; onRepair: () => void }) {
  const { presets, hardware } = state;
  const limits = hardware.limits;
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [stage, setStage] = useState<GenEvent | null>(null);
  const [progress, setProgress] = useState<{ step: number; total: number } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [copiedDiag, setCopiedDiag] = useState(false);
  const toast = useToast();
  const startedAt = useRef(0);

  useEffect(() => api().onGeneration((e) => {
    if (e.event === "stage") setStage(e); else setProgress({ step: e.step, total: e.total });
  }), []);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt.current) / 1000)), 500);
    return () => clearInterval(t);
  }, [busy]);

  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const allowed = (key: string) => { const s = presets.sizes[key]; return s.width * s.height <= limits.maxPixels && Math.max(s.width, s.height) <= limits.maxSide; };
  const canGenerate = !busy && form.prompt.trim().length > 0;

  async function generate() {
    if (!canGenerate) return;
    setBusy(true); setCancelling(false); setError(null); setStage(null); setProgress(null); setElapsed(0);
    startedAt.current = Date.now();
    try {
      const r = await unwrap(api().generate(form));
      setResult(r); onGenerated(r);
    } catch (e) {
      if (errCode(e) === "cancelled") toast.show("Generation cancelled");
      else setError({ code: errCode(e), message: errText(e) });
    } finally { setBusy(false); setStage(null); setProgress(null); }
  }
  async function cancel() { setCancelling(true); await api().cancelGeneration(); }

  const act = async (label: string, p: Promise<unknown>) => { try { await p; if (label) toast.show(label); } catch (e) { toast.show(errText(e)); } };

  const stageText = cancelling ? "Cancelling…"
    : stage?.event === "stage" && stage.stage === "loading" ? "Loading the model — the first image takes a little longer…"
    : stage?.event === "stage" && stage.stage === "saving" ? "Saving…"
    : progress ? `Step ${progress.step} of ${progress.total}` : "Starting…";

  return (
    <div className="studio" hidden={hidden}>
      <form className="controls" onSubmit={(e) => { e.preventDefault(); void generate(); }}>
        <div className="controls-scroll">
          <label className="field-label" htmlFor="prompt">Prompt <span className="count">{form.prompt.length}/1500</span></label>
          <textarea id="prompt" maxLength={1500} value={form.prompt} rows={4} disabled={busy}
            onChange={(e) => set({ prompt: e.target.value })}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void generate(); } }}
            placeholder="Warm evening light on a Lagos street, market stalls, golden hour…" />

          <div className="field-label">Style</div>
          <div className="chips" role="radiogroup" aria-label="Style">
            {Object.entries(presets.styles).map(([k, s]) => (
              <button key={k} type="button" role="radio" aria-checked={form.style === k} className={form.style === k ? "chip on" : "chip"} disabled={busy} onClick={() => set({ style: k })}>{s.label}</button>
            ))}
          </div>

          <div className="field-label">Quality</div>
          <Segmented label="Quality" value={form.quality} onChange={(q) => { const p = presets.quality[q]; set({ quality: q, steps: p.steps, guidance: p.guidance }); }}
            options={Object.entries(presets.quality).map(([k, q]) => ({ value: k, label: q.label, disabled: busy }))} />
          <p className="hint">{form.quality === "custom" ? "Custom settings" : `${form.steps} steps`}{limits.tier === "low" ? " · low-memory mode makes images slower to generate" : ""}</p>

          <div className="field-label">Size</div>
          <div className="sizes" role="radiogroup" aria-label="Size">
            {Object.entries(presets.sizes).map(([k, s]) => {
              const ok = allowed(k);
              const r = s.width / s.height;
              return (
                <button key={k} type="button" role="radio" aria-checked={form.size === k} disabled={busy || !ok}
                  title={ok ? undefined : "Needs a GPU with more memory"} className={form.size === k ? "size on" : "size"} onClick={() => set({ size: k })}>
                  <span className="glyph" style={{ width: r >= 1 ? 26 : 26 * r, height: r >= 1 ? 26 / r : 26 }} />
                  <span>{s.label}</span><small>{s.width}×{s.height}</small>
                </button>
              );
            })}
          </div>

          <details className="advanced">
            <summary><Icon name="sliders" size={16} /> Advanced</summary>
            <label className="range"><span>Steps <b>{form.steps}</b></span>
              <input type="range" min={5} max={50} value={form.steps} disabled={busy} onChange={(e) => set({ steps: +e.target.value, quality: "custom" })} /></label>
            <label className="range"><span>Prompt strength <b>{form.guidance}</b></span>
              <input type="range" min={1} max={15} step={0.5} value={form.guidance} disabled={busy} onChange={(e) => set({ guidance: +e.target.value, quality: "custom" })} /></label>
            <label className="field-label" htmlFor="seed">Seed</label>
            <div className="seed">
              <input id="seed" inputMode="numeric" placeholder="Random each time" value={form.seed ?? ""} disabled={busy}
                onChange={(e) => { const v = e.target.value.replace(/\D/g, "").slice(0, 10); set({ seed: v === "" ? null : Math.min(+v, 4294967295) }); }} />
              <Button icon="dice" aria-label="Use a random seed" title="Use a random seed" disabled={busy || form.seed === null} onClick={() => set({ seed: null })} />
            </div>
            <label className="field-label" htmlFor="negative">Avoid</label>
            <textarea id="negative" rows={2} maxLength={1000} value={form.negative} disabled={busy} onChange={(e) => set({ negative: e.target.value })} placeholder="Things you don’t want in the image" />
            <Button variant="ghost" icon="refresh" disabled={busy} onClick={() => set({ negative: presets.defaults.negative, steps: presets.quality[form.quality in presets.quality ? form.quality : "balanced"].steps, guidance: presets.quality[form.quality in presets.quality ? form.quality : "balanced"].guidance, seed: null, quality: form.quality in presets.quality ? form.quality : "balanced" })}>Reset advanced</Button>
          </details>
        </div>
        <div className="controls-foot">
          {busy
            ? <Button variant="secondary" icon="x" className="wide" disabled={cancelling} onClick={cancel}>{cancelling ? "Cancelling…" : "Cancel"}</Button>
            : <Button variant="primary" icon="sparkle" className="wide" type="submit" disabled={!canGenerate}>Generate</Button>}
          <span className="hint center">Ctrl + Enter</span>
        </div>
      </form>

      <section className="stage" aria-live="polite">
        {busy ? (
          <div className="generating">
            <span className="spinner big" />
            <strong>{stageText}</strong>
            <Progress value={progress ? progress.step / progress.total : null} label="Generation progress" />
            <span className="muted">{elapsed}s · Generating on your GPU, nothing leaves your PC</span>
          </div>
        ) : result ? (
          <figure className="result">
            <img src={result.src} alt={result.item.prompt} />
            <figcaption>
              <span className="muted">{result.item.width}×{result.item.height} · seed {result.item.seed} · {result.item.seconds.toFixed(1)}s</span>
              <div className="actions">
                <Button icon="download" onClick={() => act("", api().history.saveAs(result.item.id))}>Save as…</Button>
                <Button icon="copy" onClick={() => act("Image copied", unwrap(api().history.copy(result.item.id)))}>Copy</Button>
                <Button icon="folder" onClick={() => act("", api().history.reveal(result.item.id))}>Show in folder</Button>
                <Button icon="lock" title="Keep this seed to reproduce the image" onClick={() => { set({ seed: result.item.seed }); toast.show(`Seed ${result.item.seed} locked`); }}>Use seed</Button>
              </div>
            </figcaption>
          </figure>
        ) : (
          <div className="empty">
            <div className="big-icon"><Icon name="image" size={30} /></div>
            <h2>Your image will appear here</h2>
            <p className="muted">{engine?.status === "loading" ? "Getting the model ready…" : engine?.status === "ready" ? "The model is loaded. Describe what you want to see." : "Describe what you want to see. The first image loads the model, which can take a minute."}</p>
          </div>
        )}
        {error && !busy && (
          <div className="stage-error">
            <Notice kind="error"><strong>{error.message}</strong>{HINTS[error.code] && <div className="muted">{HINTS[error.code]}</div>}</Notice>
            <div className="row">
              {REPAIRABLE.has(error.code) && <Button variant="primary" icon="refresh" onClick={onRepair}>Repair setup</Button>}
              <Button variant="ghost" icon="copy" onClick={async () => { await api().copyDiagnostics(); setCopiedDiag(true); }}>{copiedDiag ? "Copied" : "Copy diagnostics"}</Button>
            </div>
          </div>
        )}
        {hardware.warnings.length > 0 && !busy && !result && !error && hardware.warnings.map((w) => <Notice key={w} kind="warn">{w}</Notice>)}
      </section>
      {toast.node}
    </div>
  );
}
