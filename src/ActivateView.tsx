import { useState } from "react";
import { api, unwrap, errText } from "./api";
import type { LicenseInfo } from "./types";
import { Button, Notice } from "./ui";

// Shown before setup when this build needs an activated license and this PC has none.
export function ActivateView({ license, onDone }: { license: LicenseInfo; onDone: () => void }) {
  const [key, setKey] = useState(license.savedKey || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function activate(e?: React.FormEvent) {
    e?.preventDefault();
    if (busy || !key.trim()) return;
    setBusy(true); setError("");
    try { await unwrap(api().license.activate(key)); onDone(); }
    catch (err) { setError(errText(err)); }
    finally { setBusy(false); }
  }

  return (
    <main className="center-page">
      <section className="card setup activate">
        <p className="eyebrow">License</p>
        <h1>Activate OwnGen</h1>
        <p className="lede">Enter the license key from your Gumroad receipt. One key works on one PC at a time.</p>
        {license.message && !error && <Notice kind={license.problem === "revoked" ? "error" : "warn"}>{license.message}</Notice>}
        <form onSubmit={activate}>
          <label className="field-label" htmlFor="license-key">License key</label>
          <input id="license-key" className="key-input" value={key} onChange={(e) => setKey(e.target.value)} disabled={busy}
            placeholder="XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX" autoComplete="off" spellCheck={false} autoFocus />
          {error && <Notice kind="error">{error}</Notice>}
          <div className="row">
            <Button variant="primary" icon="lock" type="submit" disabled={busy || !key.trim()}>{busy ? "Activating…" : "Activate"}</Button>
            <Button variant="ghost" type="button" onClick={() => void api().openLink("gumroadLibrary")}>Find my key in Gumroad</Button>
          </div>
        </form>
        <p className="muted small">
          Activating needs the internet once. It sends your key and an anonymous ID for this PC to the OwnGen license service;
          after that OwnGen works offline and rechecks the license about once a week when you’re online.
          Your prompts and pictures never leave this PC.
        </p>
      </section>
    </main>
  );
}
