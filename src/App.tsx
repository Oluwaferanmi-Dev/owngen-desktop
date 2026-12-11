import { useCallback, useEffect, useRef, useState } from "react";
import { api, unwrap, errText } from "./api";
import type { AppState, EngineStatus, Form, HistoryItem, SourcePicture } from "./types";
import { SettingsPanel } from "./SettingsPanel";
import { SetupView } from "./SetupView";
import { ActivateView } from "./ActivateView";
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [source, setSource] = useState<SourcePicture | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const refresh = useCallback(async () => {
    try {
      const s = await unwrap(api().getState());
      setState(s);
      setForm((f) => f ?? sanitize({ ...startForm(s), ...(s.settings.form || {}) }, s));
      setLoadError("");
    } catch (e) { setLoadError(errText(e)); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => api().onEngine(setEngine), []);
  useEffect(() => api().onLicense(() => { setSettingsOpen(false); setEngine(null); void refresh(); }), [refresh]);

  const licensed = !!state && (!state.license.required || state.license.active);
  const ready = !!state && state.hardware.ok && licensed && state.setup.ready && !repair;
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
      <div className="settings-anchor">
        <button type="button" className="icon-btn" aria-label="Settings" aria-expanded={settingsOpen} onClick={() => setSettingsOpen((o) => !o)}><Icon name="gear" /></button>
        {settingsOpen && <SettingsPanel version={state.version} tierLabel={state.hardware.limits.tierLabel} ready={ready} video={state.video} license={state.license} onRefresh={refresh} onDeactivated={() => { setEngine(null); void refresh(); }}
          onRepair={() => { if (state.setup.ready) setRepair(true); }} onClose={() => setSettingsOpen(false)} />}
      </div>
      {state.hardware.gpu && (
        <span className="gpu-chip" title={state.hardware.detail}>
          <span className={`dot ${engine?.status === "ready" ? "ok" : engine?.status === "loading" ? "busy" : engine?.status === "error" ? "bad" : ""}`} />
          {state.hardware.gpu.name.replace(/^NVIDIA\s+/, "").replace(/^GeForce\s+/, "")}
          <small>{engine?.status === "loading" ? "Starting…" : engine?.status === "ready" ? "Ready" : engine?.status === "error" ? "Engine problem" : `${(state.hardware.gpu.vramMb / 1024).toFixed(0)} GB`}</small>
        </span>
      )}
    </header>
  );

  let body;
  if (!state.hardware.ok) body = <UnsupportedView hardware={state.hardware} onRecheck={refresh} />;
  else if (!licensed) body = <ActivateView key={`${state.license.problem}`} license={state.license} onDone={refresh} />;
  else if (!state.setup.ready || repair) body = <SetupView state={state} repair={repair} onDone={() => { setRepair(false); setEngine(null); void refresh(); }} />;
  else body = (
    <>
      <StudioView state={state} form={form} setForm={updateForm} engine={engine} hidden={tab !== "create"} source={source} setSource={setSource}
        onGenerated={() => setCount((c) => (c ?? 0) + 1)} onRepair={() => setRepair(true)} onRefresh={refresh} />
      {tab === "history" && (
        <HistoryView state={state} onCount={setCount} onCreate={() => setTab("create")} onRefresh={refresh}
          onStartFrom={(s) => { setSource(s); updateForm(sanitize({ ...form, mode: "image" }, state)); setTab("create"); }}
          onUse={(i: HistoryItem) => {
            // Items made by the old engine (0.3 and older) bring back the prompt, style and seed only.
            const base = { ...form, prompt: i.prompt, style: i.style, seed: i.seed };
            const next = !i.model ? base
              : i.kind === "video" ? { ...base, mode: "video" as const, videoSize: i.size, videoLength: i.length ?? form.videoLength }
              : { ...base, mode: "image" as const, quality: i.quality, size: i.size, steps: i.steps, strength: i.strength ?? form.strength };
            updateForm(sanitize(next, state));
            setTab("create");
          }} />
      )}
    </>
  );
  return <div className="app">{header}<div className="body">{body}</div></div>;
}

// The starting form: the shared defaults with this GPU's starting quality.
function startForm(s: AppState): Form {
  const quality = s.hardware.limits.defaultQuality;
  return s.presets.quality[quality] ? { ...s.presets.defaults, quality, steps: s.presets.quality[quality].steps } : s.presets.defaults;
}

// Saved settings may predate a preset, come from the old engine, or from a more capable GPU.
function sanitize(f: Form, s: AppState): Form {
  const { presets, hardware } = s;
  const d = startForm(s);
  const quality = f.quality === "custom" || presets.quality[f.quality] ? f.quality : d.quality;
  const steps = Number.isInteger(f.steps) && f.steps >= presets.steps.min && f.steps <= presets.steps.max ? f.steps : d.steps;
  return {
    prompt: typeof f.prompt === "string" ? f.prompt : "",
    quality: quality === "custom" ? "custom" : quality,
    steps: quality === "custom" ? steps : presets.quality[quality].steps,
    size: hardware.limits.sizes.includes(f.size) ? f.size : hardware.limits.defaultSize,
    style: presets.styles[f.style] || s.extras.styles.some((x) => x.key === f.style && x.installed) ? f.style : "none",
    strength: typeof f.strength === "number" && f.strength >= presets.strength.min && f.strength <= presets.strength.max ? f.strength : presets.strength.default,
    seed: typeof f.seed === "number" ? f.seed : null,
    mode: f.mode === "video" ? "video" : "image",
    videoSize: presets.video.sizes[f.videoSize] ? f.videoSize : d.videoSize,
    videoLength: presets.video.lengths[f.videoLength] ? f.videoLength : d.videoLength,
  };
}
