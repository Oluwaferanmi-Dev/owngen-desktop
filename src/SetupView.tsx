import { useEffect, useRef, useState } from "react";
import { api, unwrap, errText } from "./api";
import type { AppState, SetupEvent } from "./types";
import { Button, Notice, Progress } from "./ui";
import { Icon } from "./icons";

type StepStatus = "pending" | "active" | "done" | "error";
type Step = { id: string; label: string; status: StepStatus; detail: string };
const INITIAL: Step[] = [
  { id: "hardware", label: "Check your graphics card", status: "pending", detail: "" },
  { id: "disk", label: "Check free disk space", status: "pending", detail: "" },
  { id: "libraries", label: "Install GPU libraries", status: "pending", detail: "About 3 GB" },
  { id: "model", label: "Download the image model", status: "pending", detail: "About 2.7 GB" },
];

export function SetupView({ state, repair, onDone }: { state: AppState; repair: boolean; onDone: () => void }) {
  const [steps, setSteps] = useState<Step[]>(INITIAL);
  const [phase, setPhase] = useState<"idle" | "running" | "failed">("idle");
  const [fraction, setFraction] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [lines, setLines] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const started = useRef(false);

  useEffect(() => api().onSetup((e: SetupEvent) => {
    if (e.type === "step") {
      setSteps((s) => s.map((x) => (x.id === e.id ? { ...x, status: e.status, detail: e.detail || x.detail } : x)));
      if (e.id === "model" && e.status === "active") setFraction(0);
      if (e.id === "libraries") setFraction(null);
    } else if (e.type === "progress") {
      setFraction(e.fraction);
      setSteps((s) => s.map((x) => (x.id === e.id ? { ...x, detail: e.detail } : x)));
    } else if (e.type === "log") {
      setLines((l) => [...l.slice(-60), e.line]);
    } else if (e.type === "complete") {
      setPhase("idle"); onDone();
    } else if (e.type === "failed") {
      setPhase("failed"); setError(e.message);
    }
  }), [onDone]);

  async function start() {
    setPhase("running"); setError(""); setLines([]);
    setSteps(INITIAL.map((s) => ({ ...s, status: "pending" })));
    try { await unwrap(api().startSetup({ repair })); } catch (e) { setPhase("failed"); setError(errText(e)); }
  }
  useEffect(() => { if (repair && !started.current) { started.current = true; void start(); } }, [repair]); // eslint-disable-line react-hooks/exhaustive-deps

  const hw = state.hardware;
  const resuming = state.setup.libraries || state.setup.model;
  return (
    <main className="center-page">
      <section className="card setup">
        <p className="eyebrow">{repair ? "Repair" : "One-time setup"}</p>
        <h1>{repair ? "Repair OwnGen" : resuming ? "Finish setting up OwnGen" : "Set up OwnGen"}</h1>
        <p className="lede">
          OwnGen downloads its GPU libraries and image model once, then creates images entirely on your PC.
          Keep this window open and stay online until it finishes. You can cancel and resume at any time.
        </p>
        <p className="muted small">
          The image model is Stable Diffusion v1.5, released under the CreativeML OpenRAIL-M license, which restricts harmful uses.
          By continuing you agree to its terms. <button type="button" className="link" onClick={() => void api().openLink("modelLicense")}>Read the license</button>
        </p>
        {hw.warnings.map((w) => <Notice key={w} kind="warn">{w}</Notice>)}
        <ol className="steps">
          {steps.map((s) => (
            <li key={s.id} className={`step step-${s.status}`}>
              <span className="step-icon">{s.status === "done" ? <Icon name="check" size={16} /> : s.status === "error" ? <Icon name="x" size={16} /> : s.status === "active" ? <span className="spinner" /> : null}</span>
              <div className="step-body">
                <strong>{s.label}</strong>
                <span className="step-detail">{s.detail}</span>
                {s.status === "active" && (s.id === "model" || s.id === "libraries") && <Progress value={s.id === "model" ? fraction : null} label={s.label} />}
              </div>
            </li>
          ))}
        </ol>
        {phase === "failed" && <Notice kind="error">{error}</Notice>}
        <div className="row">
          {phase === "running"
            ? <Button onClick={() => void api().cancelSetup()}>Cancel</Button>
            : <Button variant="primary" icon="download" onClick={start}>{phase === "failed" ? "Try again" : resuming ? "Resume setup" : "Start setup"}</Button>}
          {phase === "failed" && <Button variant="ghost" icon="copy" onClick={async () => { await api().copyDiagnostics(); setCopied(true); }}>{copied ? "Copied" : "Copy diagnostics"}</Button>}
        </div>
        {lines.length > 0 && (
          <details className="log"><summary>Technical details</summary><pre>{lines.slice(-25).join("\n")}</pre></details>
        )}
      </section>
    </main>
  );
}
