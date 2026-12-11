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
export type LengthPreset = { label: string; frames: number };
export type Presets = {
  quality: Record<string, QualityPreset>;
  sizes: Record<string, SizePreset>;
  styles: Record<string, StylePreset>;
  defaults: Form;
  steps: { min: number; max: number };
  strength: { min: number; max: number; default: number };
  video: { sizes: Record<string, SizePreset>; lengths: Record<string, LengthPreset>; fps: number };
};
export type Mode = "image" | "video";
export type Form = {
  mode: Mode; prompt: string; quality: string; size: string; style: string; steps: number; seed: number | null;
  videoSize: string; videoLength: string; strength: number;
};
// What generate() receives: the form plus the id of the chosen starting picture (image to image), if any.
export type GenerateInput = Form & { source?: string | null };
// Optional downloads: the picture enlarger and the style models.
export type ExtraBase = { id: string; installed: boolean; installing: boolean; totalBytes: number; downloadBytes: number };
export type UpscaleInfo = ExtraBase & { name: string; tile: number; factor: number };
export type StyleExtra = ExtraBase & { key: string; label: string; trigger: string; multiplier: number; file: string };
export type Extras = { upscale: UpscaleInfo | null; styles: StyleExtra[] };
export type ExtraEvent =
  | { type: "progress"; extra: string; id: string; fraction: number; detail: string }
  | { type: "complete"; extra: string }
  | { type: "failed"; extra: string; code: string; message: string };
// The starting picture for image to image, as the main process describes it.
export type SourcePicture = { id: string; name: string; width: number; height: number; thumb: string };
// Video on this PC: whether the card allows it, and whether the Video pack is downloaded.
export type VideoInfo = {
  ok: boolean; forced: boolean; reason: string | null; offered: boolean; installed: boolean; installing: boolean;
  totalBytes: number; downloadBytes: number; model: string | null;
};
export type Settings = { form?: Partial<Form> };
export type LicenseProblem = "revoked" | "moved" | "copied" | "reactivate" | "invalid_key";
export type LicenseInfo = {
  required: boolean; configured: boolean; active: boolean; keyHint: string | null; savedKey: string | null;
  activatedAt: number | null; checkedAt: number | null; problem: LicenseProblem | null; message: string | null;
};
export type SetupState = { engine: boolean; model: boolean; ready: boolean; tier: Tier; downloadBytes: { engine: number; model: number } };
export type AppState = {
  version: string; hardware: Hardware; setup: SetupState; presets: Presets; video: VideoInfo; extras: Extras; license: LicenseInfo;
  settings: Settings; outputDir: string; root: string;
};
// Items from OwnGen 0.3 and older may be videos, or carry a negative prompt and guidance.
export type HistoryItem = {
  id: string; file: string; thumb: string | null; thumbSrc?: string | null; missing: boolean;
  kind?: "image" | "video"; poster?: string; frames?: number; fps?: number; loop?: boolean;
  model?: string; negative?: string; guidance?: number;
  prompt: string; quality: string; size: string; style: string; length?: string;
  steps: number; seed: number; seconds: number; width: number; height: number;
  strength?: number; fromPicture?: boolean; sourceName?: string; upscaledFrom?: string; upscaler?: string;
  createdAt: string;
};
export type SetupEvent =
  | { type: "step"; id: string; status: "active" | "done" | "error"; detail: string }
  | { type: "progress"; id: string; fraction: number; detail: string }
  | { type: "tier"; tier: Tier; downloadBytes: { engine: number; model: number } }
  | { type: "log"; line: string }
  | { type: "complete" }
  | { type: "failed"; code: string; message: string };
export type GenStage = "starting" | "loading" | "preparing" | "generating" | "finishing" | "checking" | "saving" | "upscaling";
export type VideoPackEvent =
  | { type: "progress"; id: string; fraction: number; detail: string }
  | { type: "complete" }
  | { type: "failed"; code: string; message: string };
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
  generate(form: GenerateInput): Promise<Env<{ item: HistoryItem; src: string }>>;
  cancelGeneration(): Promise<Env<void>>;
  license: { activate(key: string): Promise<Env<LicenseInfo>>; deactivate(): Promise<Env<LicenseInfo>> };
  extras: { install(id: string): Promise<Env<void>>; cancel(): Promise<Env<void>> };
  source: { pick(): Promise<Env<SourcePicture | null>>; fromHistory(id: string): Promise<Env<SourcePicture>>; clear(): Promise<Env<void>> };
  upscale: { start(id: string): Promise<Env<{ item: HistoryItem; src: string }>>; cancel(): Promise<Env<void>> };
  video: {
    install(): Promise<Env<void>>; cancel(): Promise<Env<void>>; remove(): Promise<Env<VideoInfo>>;
    generate(form: Form): Promise<Env<{ item: HistoryItem; src: string }>>;
  };
  history: {
    list(): Promise<Env<HistoryItem[]>>; image(id: string): Promise<Env<string>>;
    reveal(id: string): Promise<Env<void>>; open(id: string): Promise<Env<void>>;
    saveAs(id: string): Promise<Env<boolean>>; copy(id: string): Promise<Env<void>>;
    remove(id: string, deleteFile: boolean): Promise<Env<void>>; clear(): Promise<Env<void>>;
  };
  openFolder(): Promise<Env<void>>;
  setSettings(patch: object): Promise<Env<void>>;
  openLink(key: "modelLicense" | "videoModelLicense" | "vcRedist" | "gumroadLibrary"): Promise<Env<void>>;
  copyDiagnostics(): Promise<Env<number>>;
  onSetup(fn: (e: SetupEvent) => void): () => void;
  onGeneration(fn: (e: GenEvent) => void): () => void;
  onEngine(fn: (e: EngineStatus) => void): () => void;
  onVideoPack(fn: (e: VideoPackEvent) => void): () => void;
  onExtra(fn: (e: ExtraEvent) => void): () => void;
  onLicense(fn: (e: LicenseInfo) => void): () => void;
}
declare global { interface Window { owngen: OwnGenApi } }
