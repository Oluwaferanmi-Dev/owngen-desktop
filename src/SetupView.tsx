import { useEffect, useRef, useState } from "react";
import { api, unwrap, errText } from "./api";
import type { AppState, SetupEvent } from "./types";
import { Button, Notice, Progress } from "./ui";
import { Icon } from "./icons";

type StepStatus = "pending" | "active" | "done" | "error";
type Step = { id: string; label: string; status: StepStatus; detail: string };
const gb = (n: number) => (n >= 1e8 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
const initial = (bytes: { engine: number; model: number }): Step[] => [
  { id: "hardware", label: "Check your graphics card", status: "pending", detail: "" },
  { id: "disk", label: "Check free disk space", status: "pending", detail: "" },
  { id: "engine", label: "Download the image engine", status: "pending", detail: bytes.engine ? `About ${gb(bytes.engine)}` : "Already installed" },
  { id: "model", label: "Download the image model", status: "pending", detail: bytes.model ? `About ${gb(bytes.model)}` : "Already installed" },
];
const PROGRESS_STEPS = new Set(["engine", "model"]);

export function SetupView({ state, repair, onDone }: { state: AppState; repair: boolean; onDone: () => void }) {
  const [steps, setSteps] = useState<Step[]>(() => initial(state.setup.downloadBytes));
  const [phase, setPhase] = useState<"idle" | "running" | "failed">("idle");
  const [fraction, setFraction] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [errorCode, setErrorCode] = useState("");
  const [lines, setLines] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const started = useRef(false);

  useEffect(() => api().onSetup((e: SetupEvent) => {
    if (e.type === "step") {
      setSteps((s) => s.map((x) => (x.id === e.id ? { ...x, status: e.status, detail: e.detail || x.detail } : x)));
      if (PROGRESS_STEPS.has(e.id) && e.status === "active") setFraction(null);
    } else if (e.type === "progress") {
      setFraction(e.fraction);
      setSteps((s) => s.map((x) => (x.id === e.id ? { ...x, detail: e.detail } : x)));
    } else if (e.type === "tier") {
      const fresh = initial(e.downloadBytes);
      setSteps((s) => s.map((x) => (x.status === "pending" ? { ...x, detail: fresh.find((f) => f.id === x.id)?.detail ?? x.detail } : x)));
    } else if (e.type === "log") {
      setLines((l) => [...l.slice(-60), e.line]);
    } else if (e.type === "complete") {
      setPhase("idle"); onDone();
    } else if (e.type === "failed") {
      setPhase("failed"); setError(e.message); setErrorCode(e.code);
    }
  }), [onDone]);

  async function start() {
    setPhase("running"); setError(""); setLines([]);
    setFraction(null);
    setSteps(initial(state.setup.downloadBytes));
    try { await unwrap(api().startSetup({ repair })); } catch (e) { setPhase("failed"); setError(errText(e)); }
  }
  useEffect(() => { if (repair && !started.current) { started.current = true; void start(); } }, [repair]); // eslint-disable-line react-hooks/exhaustive-deps

  const hw = state.hardware;
  const resuming = state.setup.engine || state.setup.model;
  const total = state.setup.downloadBytes.engine + state.setup.downloadBytes.model;
  return (
    <main className="center-page">
      <section className="card setup">
        <p className="eyebrow">{repair ? "Repair" : "One-time setup"}</p>
        <h1>{repair ? "Repair OwnGen" : resuming ? "Finish setting up OwnGen" : "Set up OwnGen"}</h1>
        <p className="lede">
          OwnGen downloads its image engine and model once{total > 0 && !repair ? ` (about ${gb(total)} for your ${hw.limits.tierLabel.toLowerCase()} pack)` : ""}, then creates images entirely on your PC.
          Keep this window open and stay online until it finishes. You can cancel and resume at any time.
        </p>
        <p className="muted small">
          The image model is Z-Image-Turbo by Tongyi Lab, and the engine is stable-diffusion.cpp. Both are open source (Apache 2.0 and MIT).
          A built-in filter blocks adult images. <button type="button" className="link" onClick={() => void api().openLink("modelLicense")}>About the model</button>
        </p>
        {hw.warnings.map((w) => <Notice key={w} kind="warn">{w}</Notice>)}
        <ol className="steps">
          {steps.map((s) => (
            <li key={s.id} className={`step step-${s.status}`}>
              <span className="step-icon">{s.status === "done" ? <Icon name="check" size={16} /> : s.status === "error" ? <Icon name="x" size={16} /> : s.status === "active" ? <span className="spinner" /> : null}</span>
              <div className="step-body">
                <strong>{s.label}</strong>
                <span className="step-detail">{s.detail}</span>
                {s.status === "active" && PROGRESS_STEPS.has(s.id) && <Progress value={fraction} label={s.label} />}
              </div>
            </li>
          ))}
        </ol>
        {phase === "failed" && <Notice kind="error">{error}</Notice>}
        <div className="row">
          {phase === "running"
            ? <Button onClick={() => void api().cancelSetup()}>Cancel</Button>
            : <Button variant="primary" icon="download" onClick={start}>{phase === "failed" ? "Try again" : resuming ? "Resume setup" : "Start setup"}</Button>}
          {phase === "failed" && errorCode === "vc_redist_missing" && <Button icon="download" onClick={() => void api().openLink("vcRedist")}>Download from Microsoft</Button>}
          {phase === "failed" && <Button variant="ghost" icon="copy" onClick={async () => { await api().copyDiagnostics(); setCopied(true); }}>{copied ? "Copied" : "Copy diagnostics"}</Button>}
        </div>
        {lines.length > 0 && (
          <details className="log"><summary>Technical details</summary><pre>{lines.slice(-25).join("\n")}</pre></details>
        )}
      </section>
    </main>
  );
}
