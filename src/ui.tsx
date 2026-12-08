import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./icons";

export function Button({ icon, children, variant = "secondary", ...rest }:
  { icon?: string; variant?: "primary" | "secondary" | "ghost" | "danger" } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...rest} className={`btn btn-${variant} ${rest.className || ""}`}>{icon && <Icon name={icon} />}{children}</button>;
}

// Two-step destructive button: first click asks, second confirms.
export function ConfirmButton({ label, confirmLabel, onConfirm, icon = "trash" }:
  { label: string; confirmLabel: string; onConfirm: () => void; icon?: string }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(false), 4000); return () => clearTimeout(t); }, [armed]);
  return armed
    ? <Button variant="danger" icon={icon} onClick={() => { setArmed(false); onConfirm(); }}>{confirmLabel}</Button>
    : <Button variant="ghost" icon={icon} onClick={() => setArmed(true)}>{label}</Button>;
}

export function Progress({ value, label }: { value: number | null; label: string }) {
  return (
    <div className="progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={value === null ? undefined : Math.round(value * 100)}>
      <div className={value === null ? "bar indeterminate" : "bar"} style={value === null ? undefined : { width: `${Math.round(value * 100)}%` }} />
    </div>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange }:
  { label: string; value: T; options: { value: T; label: ReactNode; disabled?: boolean; title?: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={o.disabled} title={o.title}
          className={value === o.value ? "on" : ""} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

export function useToast() {
  const [msg, setMsg] = useState("");
  const t = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = (m: string) => { setMsg(m); clearTimeout(t.current); t.current = setTimeout(() => setMsg(""), 2800); };
  const node = <div className={`toast ${msg ? "show" : ""}`} role="status" aria-live="polite">{msg}</div>;
  return { show, node };
}

export function Notice({ kind = "info", children }: { kind?: "info" | "warn" | "error"; children: ReactNode }) {
  return <div className={`notice notice-${kind}`} role={kind === "error" ? "alert" : undefined}><Icon name={kind === "info" ? "check" : "alert"} /><div>{children}</div></div>;
}
