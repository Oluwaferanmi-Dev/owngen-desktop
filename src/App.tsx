import { useCallback, useEffect, useRef, useState } from "react";
import { api, unwrap, errText } from "./api";
import type { AppState, EngineStatus, Form, HistoryItem, VideoState } from "./types";
import { SettingsPanel } from "./SettingsPanel";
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
  const [labsVideo, setLabsVideo] = useState(false);
  const [video, setVideo] = useState<VideoState>({ installed: false, downloadBytes: 0 });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const refresh = useCallback(async () => {
    try {
      const s = await unwrap(api().getState());
      setState(s);
      setVideo(s.video);
      setLabsVideo(!!s.settings.labs?.video);
      setForm((f) => f ?? sanitize({ ...s.presets.defaults, ...(s.settings.form || {}) }, s));
      setLoadError("");
    } catch (e) { setLoadError(errText(e)); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => api().onEngine(setEngine), []);

  const ready = !!state && state.hardware.ok && state.setup.ready && !repair;
  useEffect(() => { if (ready) void api().warmup(); }, [ready]);

  const toggleLabsVideo = (on: boolean) => {
    setLabsVideo(on);
    void api().setSettings({ labs: { video: on } });
    if (!on && form?.mode === "video") updateForm({ ...form, mode: "image" });
  };
  const refreshVideo = useCallback(async () => { try { setVideo(await unwrap(api().videoState())); } catch {} }, []);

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
        {settingsOpen && <SettingsPanel version={state.version} labsVideo={labsVideo} onLabsVideo={toggleLabsVideo}
          onRepair={() => { if (state.setup.ready) setRepair(true); }} onClose={() => setSettingsOpen(false)} />}
      </div>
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
        onGenerated={() => setCount((c) => (c ?? 0) + 1)} onRepair={() => setRepair(true)}
        labsVideo={labsVideo} video={video} onVideoInstalled={refreshVideo} />
      {tab === "history" && (
        <HistoryView state={state} onCount={setCount} onCreate={() => setTab("create")}
          onUse={(i: HistoryItem) => {
            const common = { ...form, prompt: i.prompt, negative: i.negative, style: i.style, guidance: i.guidance, seed: i.seed };
            if (i.kind === "video") {
              if (!labsVideo) toggleLabsVideo(true);
              updateForm(sanitize({ ...common, mode: "video", videoQuality: i.videoQuality ?? form.videoQuality, videoSize: i.videoSize ?? form.videoSize, loop: !!i.loop }, state));
            } else {
              updateForm(sanitize({ ...common, mode: "image", quality: i.quality, size: i.size, steps: i.steps }, state));
            }
            setTab("create");
          }} />
      )}
    </>
  );
  return <div className="app">{header}<div className="body">{body}</div></div>;
}

// Saved settings may predate a preset or come from a more capable GPU.
function sanitize(f: Form, s: AppState): Form {
  const fitsIn = (sizes: AppState["presets"]["sizes"], l: AppState["hardware"]["limits"], k: string) =>
    !!sizes[k] && sizes[k].width * sizes[k].height <= l.maxPixels && Math.max(sizes[k].width, sizes[k].height) <= l.maxSide;
  const d = s.presets.defaults;
  return {
    ...f,
    size: fitsIn(s.presets.sizes, s.hardware.limits, f.size) ? f.size : "square",
    videoSize: fitsIn(s.presets.videoSizes, s.hardware.videoLimits, f.videoSize) ? f.videoSize : "small",
    videoQuality: s.presets.videoQuality[f.videoQuality] ? f.videoQuality : d.videoQuality,
    mode: f.mode === "video" ? "video" : "image",
    loop: !!f.loop,
    style: s.presets.styles[f.style] ? f.style : "none",
    quality: f.quality === "custom" || s.presets.quality[f.quality] ? f.quality : "balanced",
  };
}
