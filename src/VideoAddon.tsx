import { useEffect, useState } from "react";
import { api, unwrap, errText } from "./api";
import type { SetupEvent, VideoState } from "./types";
import { Button, Notice, Progress } from "./ui";
import { Icon } from "./icons";

// Install / repair card for the optional video add-on (motion model + MP4 encoder).
export function VideoAddon({ video, repair, onInstalled }: { video: VideoState; repair?: boolean; onInstalled: () => void }) {
  const [phase, setPhase] = useState<"idle" | "running" | "failed">("idle");
  const [detail, setDetail] = useState("");
  const [fraction, setFraction] = useState<number | null>(null);
  const [error, setError] = useState("");
  useEffect(() => api().onVideoSetup((e: SetupEvent) => {
    if (e.type === "step" && e.status === "active") { setDetail(e.detail); setFraction(e.id === "v-model" ? 0 : null); }
    else if (e.type === "progress") { setFraction(e.fraction); setDetail(e.detail); }
    else if (e.type === "complete") { setPhase("idle"); onInstalled(); }
    else if (e.type === "failed") { setPhase("failed"); setError(e.message); }
  }), [onInstalled]);
  async function start() {
    setPhase("running"); setError(""); setDetail("Starting…"); setFraction(null);
    try { await unwrap(api().installVideo({ repair: !!repair })); } catch (e) { setPhase("failed"); setError(errText(e)); }
  }
  const b = video.downloadBytes;
  const gb = b >= 1e8 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`;
  return (
    <div className="addon card">
      <div className="big-icon"><Icon name="film" size={28} /></div>
      <h2>{repair ? "Repair the video add-on" : "Add video generation"}</h2>
      <p className="muted">
        {repair ? "OwnGen will re-check the video files and re-download anything damaged."
          : `A one-time ${gb} download (motion model and video encoder). Videos are made on your GPU and saved as MP4 in your Pictures folder.`}
      </p>
      {phase === "running" ? (
        <div className="addon-progress"><Progress value={fraction} label="Video add-on download" /><span className="muted">{detail}</span>
          <Button onClick={() => void api().cancelSetup()}>Cancel</Button></div>
      ) : (
        <Button variant="primary" icon="download" onClick={start}>{phase === "failed" ? "Try again" : repair ? "Repair" : `Download add-on (${gb})`}</Button>
      )}
      {phase === "failed" && <Notice kind="error">{error}</Notice>}
      <p className="hint">Labs feature: experimental. The model is AnimateDiff on Stable Diffusion 1.5.</p>
    </div>
  );
}
