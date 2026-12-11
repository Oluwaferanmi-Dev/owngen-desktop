// Runs in a hidden window: turns the engine's JPEG frames into an H.264 MP4 with Chromium's
// built-in encoder (WebCodecs). Windows' hardware encoder is tried first, then the software one.
// @ts-ignore: plain CommonJS module shared with the main process tests
import { mux } from "../lib/mp4.cjs";

type Job = { id: string; frames: Uint8Array[]; width: number; height: number; fps: number };
type Sample = { data: Uint8Array; key: boolean; ts: number };
declare global {
  interface Window { encoderHost: { onJob(fn: (job: Job) => void): void; done(msg: object): void } }
}

const CODEC = "avc1.42E01F";     // H.264 Constrained Baseline, level 3.1: plays on every phone

async function encodeWith(job: Job, accel: HardwareAcceleration) {
  const { width, height, fps, frames } = job;
  const config: VideoEncoderConfig = {
    codec: CODEC, width, height, framerate: fps, hardwareAcceleration: accel, latencyMode: "quality",
    bitrate: Math.round(width * height * fps * 0.4), avc: { format: "avc" },
  };
  const support = await VideoEncoder.isConfigSupported(config);
  if (!support.supported) throw new Error(`H.264 (${accel}) is not available`);
  const samples: Sample[] = [];
  let avcC: Uint8Array | null = null;
  let failure: unknown = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const d = meta?.decoderConfig?.description;
      if (d && !avcC) avcC = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)) : new Uint8Array((d as ArrayBuffer).slice(0));
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({ data, key: chunk.type === "key", ts: chunk.timestamp });
    },
    error: (e) => { failure = e; },
  });
  encoder.configure(config);
  const canvas = new OffscreenCanvas(width, height);
  const g = canvas.getContext("2d")!;
  const frameUs = 1e6 / fps;
  for (let i = 0; i < frames.length; i++) {
    if (failure) break;
    const bitmap = await createImageBitmap(new Blob([frames[i] as BlobPart], { type: "image/jpeg" }));
    g.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const frame = new VideoFrame(canvas, { timestamp: Math.round(i * frameUs), duration: Math.round(frameUs) });
    encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });       // a key frame every 2 seconds
    frame.close();
    while (encoder.encodeQueueSize > 4 && !failure) await new Promise((r) => setTimeout(r, 5));
  }
  if (!failure) await encoder.flush();
  try { encoder.close(); } catch { /* already closed after an error */ }
  if (failure) throw failure;
  if (!avcC) throw new Error("the encoder gave no H.264 configuration");
  if (samples.length !== frames.length) throw new Error(`the encoder returned ${samples.length} of ${frames.length} frames`);
  samples.sort((a, b) => a.ts - b.ts);
  return mux({ width, height, fps, avcC, samples }) as Uint8Array;
}

window.encoderHost.onJob(async (job) => {
  const t0 = performance.now();
  const errors: string[] = [];
  for (const accel of ["prefer-hardware", "prefer-software"] as HardwareAcceleration[]) {
    try {
      const mp4 = await encodeWith(job, accel);
      window.encoderHost.done({ id: job.id, ok: true, mp4, encoder: accel === "prefer-hardware" ? "hardware" : "software", ms: Math.round(performance.now() - t0) });
      return;
    } catch (e) { errors.push(`${accel}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  window.encoderHost.done({ id: job.id, ok: false, error: errors.join("; ") });
});
