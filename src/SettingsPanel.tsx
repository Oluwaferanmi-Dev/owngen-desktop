import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Button, ConfirmButton } from "./ui";
import type { LicenseInfo, VideoInfo } from "./types";
import { Icon } from "./icons";

export function SettingsPanel({ version, tierLabel, ready, video, license, onRepair, onRefresh, onDeactivated, onClose }:
  { version: string; tierLabel: string; ready: boolean; video: VideoInfo; license: LicenseInfo; onRepair: () => void; onRefresh: () => void;
    onDeactivated: () => void; onClose: () => void }) {
  const [videoError, setVideoError] = useState("");
  const [licenseError, setLicenseError] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    const onClick = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    window.addEventListener("keydown", onKey);
    setTimeout(() => window.addEventListener("mousedown", onClick), 0);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("mousedown", onClick); };
  }, [onClose]);
  return (
    <div className="popover" ref={ref} role="dialog" aria-label="Settings">
      <div className="pop-head"><strong>Settings</strong><span className="muted">OwnGen {version}</span></div>
      <section className="pop-section">
        <div className="pop-label"><Icon name="chip" size={16} /> Image model</div>
        <p className="small">Z-Image-Turbo · <strong>{tierLabel}</strong> pack for your GPU</p>
        <p className="muted small">Runs on your PC with stable-diffusion.cpp. Nothing you type or create is uploaded.{" "}
          <button type="button" className="link" onClick={() => void api().openLink("modelLicense")}>About the model</button></p>
      </section>
      <section className="pop-section">
        <div className="pop-label"><Icon name="film" size={16} /> Video model <span className="labs-tag">Beta</span></div>
        <p className="small">Wan 2.2 5B (FastWan) · <strong>{!video.ok ? "not available on this PC" : video.installed ? `installed, ${(video.totalBytes / 1e9).toFixed(1)} GB` : video.installing ? "downloading" : "not downloaded"}</strong></p>
        <p className="muted small">{!video.ok ? video.reason : "Download it from Create → Video."}{" "}
          <button type="button" className="link" onClick={() => void api().openLink("videoModelLicense")}>About the model</button></p>
        {video.installed && (
          <ConfirmButton label="Remove video pack" confirmLabel={`Delete ${(video.totalBytes / 1e9).toFixed(1)} GB of video files`}
            onConfirm={async () => { const r = await api().video.remove(); if (r.ok) onRefresh(); else setVideoError(r.message); }} />
        )}
        {videoError && <p className="small" role="alert">{videoError}</p>}
      </section>
      {license.required && license.active && (
        <section className="pop-section">
          <div className="pop-label"><Icon name="lock" size={16} /> License</div>
          <p className="small"><strong>Active on this PC</strong>{license.keyHint ? ` · key ending ${license.keyHint}` : ""}</p>
          <p className="muted small">Moving to another PC? Deactivate here first, then enter the same key on the new PC.</p>
          <ConfirmButton icon="lock" label="Deactivate this PC" confirmLabel="Deactivate — OwnGen stops working here until you activate again"
            onConfirm={async () => { setLicenseError(""); const r = await api().license.deactivate(); if (r.ok) { onClose(); onDeactivated(); } else setLicenseError(r.message); }} />
          {licenseError && <p className="small" role="alert">{licenseError}</p>}
        </section>
      )}
      <section className="pop-section actions stack">
        <Button icon="folder" onClick={() => void api().openFolder()}>Open images folder</Button>
        <Button icon="copy" onClick={async () => { await api().copyDiagnostics(); setCopied(true); }}>{copied ? "Diagnostics copied" : "Copy diagnostics"}</Button>
        {ready && <Button variant="ghost" icon="refresh" onClick={() => { onClose(); onRepair(); }}>Repair setup</Button>}
      </section>
    </div>
  );
}
