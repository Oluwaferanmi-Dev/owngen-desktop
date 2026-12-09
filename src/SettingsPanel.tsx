import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Button } from "./ui";
import { Icon } from "./icons";

export function SettingsPanel({ version, labsVideo, onLabsVideo, onRepair, onClose }:
  { version: string; labsVideo: boolean; onLabsVideo: (on: boolean) => void; onRepair: () => void; onClose: () => void }) {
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
        <div className="pop-label"><Icon name="flask" size={16} /> Labs</div>
        <label className="switch-row">
          <span>
            <strong>Video generation</strong>
            <small className="muted">Experimental. Makes 2-second clips from a prompt. Needs a 1.7 GB add-on and a capable GPU; results and speed vary.</small>
          </span>
          <input type="checkbox" role="switch" aria-label="Video generation (Labs)" checked={labsVideo} onChange={(e) => onLabsVideo(e.target.checked)} />
        </label>
      </section>
      <section className="pop-section actions stack">
        <Button icon="folder" onClick={() => void api().openFolder()}>Open images folder</Button>
        <Button icon="copy" onClick={async () => { await api().copyDiagnostics(); setCopied(true); }}>{copied ? "Diagnostics copied" : "Copy diagnostics"}</Button>
        <Button variant="ghost" icon="refresh" onClick={() => { onClose(); onRepair(); }}>Repair setup</Button>
      </section>
    </div>
  );
}
