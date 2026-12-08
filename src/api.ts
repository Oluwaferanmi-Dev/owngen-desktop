export class ApiError extends Error {
  constructor(public code: string, message: string) { super(message); }
}
export async function unwrap<T>(p: Promise<{ ok: true; value: T } | { ok: false; code: string; message: string }>): Promise<T> {
  const r = await p;
  if (!r.ok) throw new ApiError(r.code, r.message);
  return r.value;
}
export const api = () => window.owngen;
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const errCode = (e: unknown) => (e instanceof ApiError ? e.code : "failed");
