export type Gpu = { name: string; vramMb: number; driver: string; capability: number | null };
export type Limits = { tier: "low" | "standard"; maxPixels: number; maxSide: number };
export type Hardware = {
  ok: boolean; status: string; title: string; detail: string;
  gpu: Gpu | null; warnings: string[]; limits: Limits; videoLimits: Limits;
};
export type QualityPreset = { label: string; steps: number; guidance: number };
export type SizePreset = { label: string; width: number; height: number };
export type StylePreset = { label: string; suffix: string; negative: string };
export type Presets = {
  quality: Record<string, QualityPreset>;
  sizes: Record<string, SizePreset>;
  styles: Record<string, StylePreset>;
  defaults: Form;
  videoQuality: Record<string, QualityPreset>;
  videoSizes: Record<string, SizePreset>;
  video: { frames: number; fps: number };
};
export type Form = {
  prompt: string; negative: string; quality: string; size: string; style: string;
  steps: number; guidance: number; seed: number | null;
  mode: "image" | "video"; videoQuality: string; videoSize: string; loop: boolean;
};
export type VideoState = { installed: boolean; downloadBytes: number };
export type Settings = { form?: Partial<Form>; labs?: { video?: boolean } };
export type SetupState = { libraries: boolean; model: boolean; ready: boolean };
export type AppState = {
  version: string; hardware: Hardware; setup: SetupState; presets: Presets;
  settings: Settings; outputDir: string; root: string; video: VideoState;
};
export type HistoryItem = {
  id: string; file: string; thumb: string | null; thumbSrc?: string | null; missing: boolean;
  kind?: "image" | "video"; poster?: string; frames?: number; fps?: number; loop?: boolean;
  videoQuality?: string; videoSize?: string;
  prompt: string; negative: string; quality: string; size: string; style: string;
  steps: number; guidance: number; seed: number; seconds: number; width: number; height: number;
  createdAt: string;
};
export type SetupEvent =
  | { type: "step"; id: string; status: "active" | "done" | "error"; detail: string }
  | { type: "progress"; id: string; fraction: number; detail: string }
  | { type: "log"; line: string }
  | { type: "complete" }
  | { type: "failed"; code: string; message: string };
export type GenEvent =
  | { event: "stage"; stage: "loading" | "generating" | "saving" }
  | { event: "progress"; step: number; total: number };
export type EngineStatus = { status: "loading" | "ready" | "error"; code?: string; message?: string };
type Env<T> = { ok: true; value: T } | { ok: false; code: string; message: string };
export interface OwnGenApi {
  getState(): Promise<Env<AppState>>;
  refreshHardware(): Promise<Env<Hardware>>;
  startSetup(opts?: { repair?: boolean }): Promise<Env<void>>;
  cancelSetup(): Promise<Env<void>>;
  warmup(): Promise<Env<void>>;
  generate(form: Form): Promise<Env<{ item: HistoryItem; src: string }>>;
  generateVideo(form: Form): Promise<Env<{ item: HistoryItem; src: string; poster: string }>>;
  installVideo(opts?: { repair?: boolean }): Promise<Env<void>>;
  videoState(): Promise<Env<VideoState>>;
  onVideoSetup(fn: (e: SetupEvent) => void): () => void;
  cancelGeneration(): Promise<Env<void>>;
  history: {
    list(): Promise<Env<HistoryItem[]>>; image(id: string): Promise<Env<string>>;
    reveal(id: string): Promise<Env<void>>; open(id: string): Promise<Env<void>>;
    saveAs(id: string): Promise<Env<boolean>>; copy(id: string): Promise<Env<void>>;
    remove(id: string, deleteFile: boolean): Promise<Env<void>>; clear(): Promise<Env<void>>;
  };
  openFolder(): Promise<Env<void>>;
  setSettings(patch: object): Promise<Env<void>>;
  openLink(key: "modelLicense"): Promise<Env<void>>;
  copyDiagnostics(): Promise<Env<number>>;
  onSetup(fn: (e: SetupEvent) => void): () => void;
  onGeneration(fn: (e: GenEvent) => void): () => void;
  onEngine(fn: (e: EngineStatus) => void): () => void;
}
declare global { interface Window { owngen: OwnGenApi } }
