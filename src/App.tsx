import { useCallback, useEffect, useRef, useState } from "react";
import { api, unwrap, errText } from "./api";
import type { AppState, EngineStatus, Form, HistoryItem } from "./types";
import { SetupView } from "./SetupView";
import { UnsupportedView } from "./UnsupportedView";
import { StudioView } from "./StudioView";
import { HistoryView } from "./HistoryView";
import { Button } from "./ui";
import { Icon } from "./icons";

type Tab = "create" | "history";

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [tab, setTab] = useState<Tab>("create");
  const [engine, setEngine] = useState<EngineStatus | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [repair, setRepair] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const refresh = useCallback(async () => {
    try {
      const s = await unwrap(api().getState());
      setState(s);
      setForm((f) => f ?? sanitize({ ...s.presets.defaults, ...(s.settings.form || {}) }, s));
      setLoadError("");
    } catch (e) { setLoadError(errText(e)); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => api().onEngine(setEngine), []);

  const ready = !!state && state.hardware.ok && state.setup.ready && !repair;
  useEffect(() => { if (ready) void api().warmup(); }, [ready]);

  const updateForm = (f: Form) => {
    setForm(f);
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void api().setSettings({ form: f }), 500);
  };

  if (loadError) return <main className="center-page"><section className="card setup"><h1>OwnGen couldn’t start</h1><p className="lede">{loadError}</p><Button variant="primary" icon="refresh" onClick={refresh}>Try again</Button></section></main>;
  if (!state || !form) return <main className="center-page"><span className="spinner big" aria-label="Loading" /></main>;

  const header = (
    <header className="topbar">
      <img className="logo" src="assets/brand/owngen-logo-horizontal-on-dark.svg" alt="OwnGen" />
      {ready && (
        <nav className="tabs" aria-label="Sections">
          <button type="button" className={tab === "create" ? "on" : ""} aria-current={tab === "create" ? "page" : undefined} onClick={() => setTab("create")}><Icon name="sparkle" /> Create</button>
          <button type="button" className={tab === "history" ? "on" : ""} aria-current={tab === "history" ? "page" : undefined} onClick={() => setTab("history")}><Icon name="history" /> History{count ? <span className="badge">{count}</span> : null}</button>
        </nav>
      )}
      <span className="spacer" />
      {state.hardware.gpu && (
        <span className="gpu-chip" title={state.hardware.detail}>
          <span className={`dot ${engine?.status === "ready" ? "ok" : engine?.status === "loading" ? "busy" : engine?.status === "error" ? "bad" : ""}`} />
          {state.hardware.gpu.name.replace(/^NVIDIA\s+/, "").replace(/^GeForce\s+/, "")}
          <small>{engine?.status === "loading" ? "Loading model…" : engine?.status === "ready" ? "Ready" : `${(state.hardware.gpu.vramMb / 1024).toFixed(0)} GB`}</small>
        </span>
      )}
    </header>
  );

  let body;
  if (!state.hardware.ok) body = <UnsupportedView hardware={state.hardware} onRecheck={refresh} />;
  else if (!state.setup.ready || repair) body = <SetupView state={state} repair={repair} onDone={() => { setRepair(false); setEngine(null); void refresh(); }} />;
  else body = (
    <>
      <StudioView state={state} form={form} setForm={updateForm} engine={engine} hidden={tab !== "create"}
        onGenerated={() => setCount((c) => (c ?? 0) + 1)} onRepair={() => setRepair(true)} />
      {tab === "history" && (
        <HistoryView state={state} onCount={setCount} onCreate={() => setTab("create")}
          onUse={(i: HistoryItem) => { updateForm(sanitize({ ...form, prompt: i.prompt, negative: i.negative, quality: i.quality, size: i.size, style: i.style, steps: i.steps, guidance: i.guidance, seed: i.seed }, state)); setTab("create"); }} />
      )}
    </>
  );
  return <div className="app">{header}<div className="body">{body}</div></div>;
}

// Saved settings may predate a preset or come from a more capable GPU.
function sanitize(f: Form, s: AppState): Form {
  const sizes = s.presets.sizes, l = s.hardware.limits;
  const fits = (k: string) => !!sizes[k] && sizes[k].width * sizes[k].height <= l.maxPixels && Math.max(sizes[k].width, sizes[k].height) <= l.maxSide;
  return {
    ...f,
    size: fits(f.size) ? f.size : "square",
    style: s.presets.styles[f.style] ? f.style : "none",
    quality: f.quality === "custom" || s.presets.quality[f.quality] ? f.quality : "balanced",
  };
}
