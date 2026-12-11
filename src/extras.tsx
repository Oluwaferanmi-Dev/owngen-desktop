import { useEffect, useRef, useState } from "react";
import { api, unwrap, errText } from "./api";
import type { ExtraBase } from "./types";

export const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

// Downloads an optional add-on (the picture enlarger or a style model) and says how it is going.
// `ensure` resolves when the add-on is installed, and rejects with a plain message if the download fails or is paused.
export function useExtras(onDone: () => Promise<void> | void) {
  const [progress, setProgress] = useState<{ id: string; fraction: number; detail: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const waiting = useRef<{ id: string; resolve: () => void; reject: (e: Error) => void } | null>(null);

  useEffect(() => api().onExtra((e) => {
    const w = waiting.current;
    if (!w || w.id !== e.extra) return;
    if (e.type === "progress") setProgress({ id: e.extra, fraction: e.fraction, detail: e.detail });
    else {
      waiting.current = null; setProgress(null);
      if (e.type === "complete") { void Promise.resolve(onDone()).then(w.resolve); }
      else { void onDone(); w.reject(new Error(e.code === "cancelled" ? "Download paused. Your progress is saved." : e.message)); }
    }
  }), [onDone]);

  async function ensure(x: ExtraBase): Promise<void> {
    if (x.installed) return;
    setError(null);
    const done = new Promise<void>((resolve, reject) => { waiting.current = { id: x.id, resolve, reject }; });
    done.catch(() => {});
    setProgress({ id: x.id, fraction: 0, detail: "Starting the download…" });
    try { await unwrap(api().extras.install(x.id)); }
    catch (e) { waiting.current = null; setProgress(null); throw new Error(errText(e)); }
    try { await done; } catch (e) { setError((e as Error).message); throw e; }
  }
  return { progress, error, ensure, cancel: () => void api().extras.cancel(), clearError: () => setError(null) };
}
