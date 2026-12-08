import { useState } from "react";
import { api, unwrap } from "./api";
import type { Hardware } from "./types";
import { Button } from "./ui";
import { Icon } from "./icons";

export function UnsupportedView({ hardware, onRecheck }: { hardware: Hardware; onRecheck: () => void }) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <main className="center-page">
      <section className="card setup">
        <div className="big-icon warn"><Icon name="chip" size={28} /></div>
        <h1>{hardware.title}</h1>
        <p className="lede">{hardware.detail}</p>
        <p className="muted">OwnGen runs on Windows 10 or 11 with an NVIDIA GeForce GPU that has at least 4 GB of video memory.</p>
        <div className="row">
          <Button variant="primary" icon="refresh" disabled={busy} onClick={async () => { setBusy(true); try { await unwrap(api().refreshHardware()); onRecheck(); } finally { setBusy(false); } }}>Check again</Button>
          <Button variant="ghost" icon="copy" onClick={async () => { await api().copyDiagnostics(); setCopied(true); }}>{copied ? "Copied" : "Copy diagnostics"}</Button>
        </div>
      </section>
    </main>
  );
}
