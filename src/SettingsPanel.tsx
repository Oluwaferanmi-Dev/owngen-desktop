import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Button } from "./ui";
import { Icon } from "./icons";

export function SettingsPanel({ version, tierLabel, ready, onRepair, onClose }:
  { version: string; tierLabel: string; ready: boolean; onRepair: () => void; onClose: () => void }) {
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
      <section className="pop-section actions stack">
        <Button icon="folder" onClick={() => void api().openFolder()}>Open images folder</Button>
        <Button icon="copy" onClick={async () => { await api().copyDiagnostics(); setCopied(true); }}>{copied ? "Diagnostics copied" : "Copy diagnostics"}</Button>
        {ready && <Button variant="ghost" icon="refresh" onClick={() => { onClose(); onRepair(); }}>Repair setup</Button>}
      </section>
    </div>
  );
}
