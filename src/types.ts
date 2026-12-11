export type Gpu = { name: string; vramMb: number; driver: string; capability: number | null };
export type Tier = "low" | "medium" | "standard" | "high";
export type Limits = { tier: Tier; tierLabel: string; sizes: string[]; defaultSize: string; defaultQuality: string };
export type Hardware = {
  ok: boolean; status: string; title: string; detail: string;
  gpu: Gpu | null; warnings: string[]; limits: Limits; ramBytes: number;
};
export type QualityPreset = { label: string; steps: number };
export type SizePreset = { label: string; width: number; height: number };
export type StylePreset = { label: string; suffix: string };
export type Presets = {
  quality: Record<string, QualityPreset>;
  sizes: Record<string, SizePreset>;
  styles: Record<string, StylePreset>;
  defaults: Form;
  steps: { min: number; max: number };
};
export type Form = { prompt: string; quality: string; size: string; style: string; steps: number; seed: number | null };
export type Settings = { form?: Partial<Form> };
export type SetupState = { engine: boolean; model: boolean; ready: boolean; tier: Tier; downloadBytes: { engine: number; model: number } };
export type AppState = {
  version: string; hardware: Hardware; setup: SetupState; presets: Presets;
  settings: Settings; outputDir: string; root: string;
};
// Items from OwnGen 0.3 and older may be videos, or carry a negative prompt and guidance.
export type HistoryItem = {
  id: string; file: string; thumb: string | null; thumbSrc?: string | null; missing: boolean;
  kind?: "image" | "video"; poster?: string; frames?: number; fps?: number; loop?: boolean;
  model?: string; negative?: string; guidance?: number;
  prompt: string; quality: string; size: string; style: string;
  steps: number; seed: number; seconds: number; width: number; height: number;
  createdAt: string;
};
export type SetupEvent =
  | { type: "step"; id: string; status: "active" | "done" | "error"; detail: string }
  | { type: "progress"; id: string; fraction: number; detail: string }
  | { type: "tier"; tier: Tier; downloadBytes: { engine: number; model: number } }
  | { type: "log"; line: string }
  | { type: "complete" }
  | { type: "failed"; code: string; message: string };
export type GenStage = "starting" | "loading" | "preparing" | "generating" | "finishing" | "checking";
export type GenEvent =
  | { event: "stage"; stage: GenStage }
  | { event: "progress"; stage: GenStage; step: number; total: number };
export type EngineStatus = { status: "loading" | "ready" | "error"; code?: string; message?: string };
type Env<T> = { ok: true; value: T } | { ok: false; code: string; message: string };
export interface OwnGenApi {
  getState(): Promise<Env<AppState>>;
  refreshHardware(): Promise<Env<Hardware>>;
  startSetup(opts?: { repair?: boolean }): Promise<Env<void>>;
  cancelSetup(): Promise<Env<void>>;
  warmup(): Promise<Env<void>>;
  generate(form: Form): Promise<Env<{ item: HistoryItem; src: string }>>;
  cancelGeneration(): Promise<Env<void>>;
  history: {
    list(): Promise<Env<HistoryItem[]>>; image(id: string): Promise<Env<string>>;
    reveal(id: string): Promise<Env<void>>; open(id: string): Promise<Env<void>>;
    saveAs(id: string): Promise<Env<boolean>>; copy(id: string): Promise<Env<void>>;
    remove(id: string, deleteFile: boolean): Promise<Env<void>>; clear(): Promise<Env<void>>;
  };
  openFolder(): Promise<Env<void>>;
  setSettings(patch: object): Promise<Env<void>>;
  openLink(key: "modelLicense" | "vcRedist"): Promise<Env<void>>;
  copyDiagnostics(): Promise<Env<number>>;
  onSetup(fn: (e: SetupEvent) => void): () => void;
  onGeneration(fn: (e: GenEvent) => void): () => void;
  onEngine(fn: (e: EngineStatus) => void): () => void;
}
declare global { interface Window { owngen: OwnGenApi } }
