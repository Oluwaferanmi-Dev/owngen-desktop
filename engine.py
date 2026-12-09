"""OwnGen generation worker.

A long-lived process that speaks newline-delimited JSON on stdin/stdout.
Anything printed by libraries goes to stderr; stdout is reserved for protocol.

Requests (stdin), one JSON object per line:
  {"id": 1, "cmd": "load"}
  {"id": 2, "cmd": "generate", "params": {...}, "output": "C:/path/out.png"}
  {"id": 3, "cmd": "generate_video", "params": {...}, "output": "C:/path/out.mp4", "poster": "C:/path/poster.png"}
  {"cmd": "cancel"}
  {"cmd": "shutdown"}

Events (stdout):
  {"event": "ready", "cuda": true, "gpu": "...", "vram_mb": 4096, "limits": {...}, "video_limits": {...}}
  {"id": N, "event": "stage", "stage": "loading" | "generating" | "saving"}
  {"id": N, "event": "progress", "step": 3, "total": 25}
  {"id": N, "event": "done", "path": "...", "seed": 123, "seconds": 8.2}
  {"id": N, "event": "error", "code": "...", "message": "..."}

Set OWNGEN_FAKE_ENGINE=1 to run without torch (used by automated tests only).
"""
import json
import os
import queue
import sys
import threading
import time
import traceback
import faulthandler
import zlib
import struct
import gc
from pathlib import Path

PROTO = sys.stdout
sys.stdout = sys.stderr  # keep library chatter off the protocol channel

FAKE = os.environ.get("OWNGEN_FAKE_ENGINE") == "1"
MODEL_DIR = Path(os.environ.get("OWNGEN_MODEL_DIR", "model"))
VIDEO_DIR = Path(os.environ.get("OWNGEN_VIDEO_DIR", "video"))
RAM_MB = int(os.environ.get("OWNGEN_RAM_MB", "16384"))
FRAMES, FPS = 16, 8          # AnimateDiff motion modules are trained on 16-frame clips
KEEP_BOTH_PIPES_RAM_MB = 12000  # below this, the video pipeline is freed when switching back to images
MIN_SIDE, MAX_SIDE = 256, 768
LOW_VRAM_MB = 6000  # below this the model is offloaded to system RAM


class EngineError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


class Cancelled(Exception):
    pass


_send_lock = threading.Lock()
STALL_DUMP_S = int(os.environ.get("OWNGEN_STALL_DUMP_S", "90"))


def note(msg):
    """Progress note for the log (stderr). Never include prompts here."""
    print(f"[engine] {msg}", file=sys.stderr, flush=True)


class Watchdog:
    """While active, dump every thread's stack to stderr each `seconds` so a hang shows where it is stuck."""
    def __init__(self, seconds=None):
        self.seconds = seconds or STALL_DUMP_S

    def __enter__(self):
        try:
            faulthandler.dump_traceback_later(self.seconds, repeat=True, file=sys.stderr)
        except Exception:
            pass
        return self

    def __exit__(self, *exc):
        try:
            faulthandler.cancel_dump_traceback_later()
        except Exception:
            pass
        return False


def poll_lines(peek, read, sleep=time.sleep, interval=0.05):
    """Yield text lines from a pipe without ever leaving a blocking read pending.

    On Windows the stdin pipe given to us is synchronous: while one thread waits in ReadFile on it, other
    operations on that pipe (GetFileType, a child process inheriting it) block until the read returns. That
    can freeze library code (torch/diffusers imports, model loading) for as long as no command arrives.
    So we only read when PeekNamedPipe says data is waiting. `peek()` returns the bytes available, `read(n)`
    returns up to n bytes; either raising OSError (e.g. broken pipe) or reading nothing ends the stream.
    """
    buf = b""
    while True:
        try:
            avail = peek()
            if not avail:
                sleep(interval)
                continue
            data = read(avail)
        except OSError:
            break
        if not data:
            break
        buf += data
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            yield line.decode("utf-8", "replace")
    if buf.strip():
        yield buf.decode("utf-8", "replace")


def stdin_lines():
    if os.name == "nt":
        try:
            import msvcrt
            import _winapi
            handle = msvcrt.get_osfhandle(sys.stdin.fileno())
            _winapi.PeekNamedPipe(handle, 0)  # raises if stdin is not a pipe (e.g. a console)
        except Exception:
            handle = None
        if handle is not None:
            note("command channel: polled pipe")
            yield from poll_lines(lambda: _winapi.PeekNamedPipe(handle, 0)[0],
                                  lambda n: _winapi.ReadFile(handle, n)[0])
            return
    for line in sys.stdin:
        yield line


def send(obj):
    with _send_lock:
        PROTO.write(json.dumps(obj) + "\n")
        PROTO.flush()


def limits_for(vram_mb):
    """Keep this in step with limitsFor() in lib/hardware.cjs."""
    if vram_mb < LOW_VRAM_MB:
        return {"tier": "low", "max_pixels": 512 * 640, "max_side": 640}
    return {"tier": "standard", "max_pixels": 768 * 768, "max_side": MAX_SIDE}


def validate(params, limits):
    def num(name, lo, hi, kind=float, default=None):
        value = params.get(name, default)
        try:
            value = kind(value)
        except (TypeError, ValueError):
            raise EngineError("bad_params", f"{name} must be a number.")
        if not lo <= value <= hi:
            raise EngineError("bad_params", f"{name} must be between {lo} and {hi}.")
        return value

    prompt = str(params.get("prompt", "")).strip()
    if not prompt or len(prompt) > 2000:
        raise EngineError("bad_params", "Enter a prompt up to 2,000 characters.")
    negative = str(params.get("negative", ""))[:1000]
    width = num("width", MIN_SIDE, MAX_SIDE, int, 512)
    height = num("height", MIN_SIDE, MAX_SIDE, int, 512)
    if width % 8 or height % 8:
        raise EngineError("bad_params", "Width and height must be multiples of 8.")
    if width * height > limits["max_pixels"] or max(width, height) > limits["max_side"]:
        raise EngineError(
            "too_large",
            f"{width}x{height} is too large for this GPU. Choose a smaller size.",
        )
    steps = num("steps", 1, 60, int, 25)
    guidance = num("guidance", 1, 20, float, 7.5)
    seed = params.get("seed")
    if seed is None or seed == "":
        seed = int.from_bytes(os.urandom(4), "big")
    else:
        seed = num("seed", 0, 2**32 - 1, int)
    return dict(prompt=prompt, negative=negative, width=width, height=height,
                steps=steps, guidance=guidance, seed=seed)


def video_limits_for(vram_mb):
    """Keep this in step with videoLimitsFor() in lib/params.cjs."""
    if vram_mb < LOW_VRAM_MB:
        return {"tier": "low", "max_pixels": 512 * 384, "max_side": 512}
    return {"tier": "standard", "max_pixels": 512 * 512, "max_side": 640}


def validate_video(params, vlimits):
    lim = {"max_pixels": vlimits["max_pixels"], "max_side": vlimits["max_side"]}
    p = validate({**params, "steps": params.get("steps", 20)}, lim)
    if p["steps"] > 50:
        raise EngineError("bad_params", "steps must be between 1 and 50.")
    p["loop"] = bool(params.get("loop", False))
    return p


def encode_mp4(frames, width, height, target, loop=False, fps=FPS):
    """frames: list of raw RGB24 bytes. Writes an H.264 MP4 that browsers and phones can play."""
    try:
        import imageio_ffmpeg
    except ImportError:
        raise EngineError("video_libs_missing", "The video encoder is missing. Re-install the video add-on.")
    seq = list(frames) + (list(reversed(frames[1:-1])) if loop else [])
    writer = imageio_ffmpeg.write_frames(
        str(target), (width, height), fps=fps, codec="libx264", pix_fmt_out="yuv420p",
        output_params=["-crf", "18", "-movflags", "+faststart"], macro_block_size=8, ffmpeg_log_level="error")
    writer.send(None)
    try:
        for frame in seq:
            writer.send(frame)
    finally:
        writer.close()


# ---------------------------------------------------------------- fake backend
def _png_bytes(width, height, seed):
    """Minimal dependency-free PNG so tests can run without torch or Pillow."""
    rows = bytearray()
    for y in range(height):
        rows.append(0)
        for x in range(width):
            rows += bytes(((x + seed) % 256, (y * 2 + seed) % 256, (x + y) % 256))

    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes(rows)))
            + chunk(b"IEND", b""))


class FakeBackend:
    def info(self):
        return {"cuda": True, "gpu": "Fake GPU", "vram_mb": int(os.environ.get("OWNGEN_FAKE_VRAM", "4096"))}

    def load(self, say):
        say("loading")

    def generate(self, p, target, progress, cancelled):
        delay = float(os.environ.get("OWNGEN_FAKE_STEP_DELAY", "0.01"))
        if "__oom__" in p["prompt"]:
            raise EngineError("out_of_memory", "Not enough GPU memory.")
        if "__filtered__" in p["prompt"]:
            raise EngineError("filtered", "filtered")
        for i in range(p["steps"]):
            if cancelled():
                raise Cancelled()
            time.sleep(delay)
            progress(i + 1, p["steps"])
        target.write_bytes(_png_bytes(p["width"], p["height"], p["seed"]))

    def generate_video(self, p, target, poster, progress, cancelled, say=lambda s: None):
        delay = float(os.environ.get("OWNGEN_FAKE_STEP_DELAY", "0.01"))
        if "__oom__" in p["prompt"]:
            raise EngineError("out_of_memory", "Not enough GPU memory.")
        if "__filtered__" in p["prompt"]:
            raise EngineError("filtered", "filtered")
        if not (VIDEO_DIR / "config.json").exists():
            raise EngineError("video_missing", "The video add-on is not installed.")
        for i in range(p["steps"]):
            if cancelled():
                raise Cancelled()
            time.sleep(delay)
            progress(i + 1, p["steps"])
        w, h = p["width"], p["height"]
        frames = []
        for f in range(FRAMES):
            row = bytes(((x * 2 + f * 12 + p["seed"]) % 256, (f * 9) % 256, (x + p["seed"]) % 256)[c] for x in range(w) for c in range(3))
            frames.append(row * h)
        encode_mp4(frames, w, h, target, p["loop"])
        poster.write_bytes(_png_bytes(w, h, p["seed"]))


# ---------------------------------------------------------------- real backend
class TorchBackend:
    def __init__(self):
        self.torch = None
        self.pipe = None
        self.vpipe = None
        self.active = None   # "image" | "video": which pipeline currently owns the GPU
        self.low = True

    def _import(self):
        if self.torch is not None:
            return self.torch
        try:
            t0 = time.time()
            note("importing torch")
            import torch  # noqa: F401
            note(f"torch {getattr(torch, '__version__', '?')} imported in {time.time() - t0:.1f}s")
            t0 = time.time()
            import diffusers  # noqa: F401
            note(f"diffusers imported in {time.time() - t0:.1f}s")
        except ImportError as exc:
            if "DLL" in str(exc):
                raise EngineError("libs_missing", "Windows is missing a component the GPU libraries need. "
                                  "Install the Microsoft Visual C++ Redistributable (x64), restart your PC and try again.")
            raise EngineError("libs_missing", f"GPU libraries are missing ({exc.name}). Re-run setup.")
        import torch
        self.torch = torch
        return torch

    def info(self):
        torch = self._import()
        t0 = time.time()
        if not torch.cuda.is_available():
            note("CUDA not available")
            return {"cuda": False, "gpu": None, "vram_mb": 0}
        props = torch.cuda.get_device_properties(0)
        note(f"CUDA ready in {time.time() - t0:.1f}s: {props.name}, {props.total_memory // (1024 * 1024)} MB")
        return {"cuda": True, "gpu": props.name, "vram_mb": int(props.total_memory // (1024 * 1024))}

    def load(self, say):
        if self.pipe is not None:
            return
        torch = self._import()
        if not torch.cuda.is_available():
            raise EngineError("cuda_unavailable",
                              "CUDA is unavailable. Update your NVIDIA driver and re-run setup.")
        if not (MODEL_DIR / "model_index.json").exists():
            raise EngineError("model_missing", "The model is not installed. Re-run setup.")
        say("loading")
        t0 = time.time()
        note("loading model")
        from diffusers import StableDiffusionPipeline
        try:
            pipe = StableDiffusionPipeline.from_pretrained(
                str(MODEL_DIR), local_files_only=True, use_safetensors=True,
                torch_dtype=torch.float16, variant="fp16")
            pipe.set_progress_bar_config(disable=True)
            vram_mb = self.info()["vram_mb"]
            self.low = vram_mb < LOW_VRAM_MB
            if self.low:
                pipe.enable_model_cpu_offload()
                pipe.enable_attention_slicing()
                pipe.enable_vae_slicing()
            else:
                pipe.to("cuda")
            note(f"model loaded in {time.time() - t0:.1f}s ({'low-memory' if self.low else 'standard'} mode)")
        except EngineError:
            raise
        except Exception as exc:
            if self._is_oom(exc):
                raise EngineError("out_of_memory", "Not enough GPU memory to load the model.")
            raise EngineError("model_invalid", f"The model could not be loaded ({exc}). Re-run setup to repair it.")
        self.pipe = pipe
        self.active = "image"

    def _load_video(self, say):
        if self.vpipe is not None:
            return
        if not (VIDEO_DIR / "config.json").exists():
            raise EngineError("video_missing", "The video add-on is not installed. Install it from the Video tab.")
        say("loading")
        torch = self.torch
        try:
            from diffusers import AnimateDiffPipeline, EulerAncestralDiscreteScheduler, MotionAdapter
            adapter = MotionAdapter.from_pretrained(str(VIDEO_DIR), torch_dtype=torch.float16, local_files_only=True)
            vpipe = AnimateDiffPipeline.from_pipe(self.pipe, motion_adapter=adapter)
            vpipe.unet.to(dtype=torch.float16)
            vpipe.scheduler = EulerAncestralDiscreteScheduler.from_config(self.pipe.scheduler.config, beta_schedule="linear")
            vpipe.set_progress_bar_config(disable=True)
            vpipe.enable_vae_slicing()
        except EngineError:
            raise
        except Exception as exc:
            if self._is_oom(exc):
                raise EngineError("out_of_memory", "Not enough memory to load the video model.")
            raise EngineError("video_invalid", f"The video model could not be loaded ({exc}). Repair the video add-on.")
        self.vpipe = vpipe
        self.active = None  # force _activate to set up placement

    def _activate(self, kind):
        """from_pipe shares text encoder/VAE between the pipelines but does not manage offload hooks,
        so whenever we switch, re-arm offload (low VRAM) or move the inactive UNet off the GPU."""
        if self.active == kind:
            return
        torch = self.torch
        target = self.pipe if kind == "image" else self.vpipe
        other = self.vpipe if kind == "image" else self.pipe
        if kind == "image" and self.vpipe is not None and RAM_MB < KEEP_BOTH_PIPES_RAM_MB:
            self.vpipe = None
            other = None
            gc.collect()
        if self.low:
            target.enable_model_cpu_offload()
            try:
                target.enable_attention_slicing()
            except Exception:
                pass
        else:
            if other is not None:
                other.unet.to("cpu")
            target.to("cuda")
        torch.cuda.empty_cache()
        self.active = kind

    def _is_oom(self, exc):
        torch = self.torch
        return isinstance(exc, torch.cuda.OutOfMemoryError) or "out of memory" in str(exc).lower()

    def generate(self, p, target, progress, cancelled):
        torch = self.torch
        self._activate("image")
        pipe = self.pipe
        pipe._interrupt = False

        def on_step(pipeline, step, timestep, kwargs):
            progress(step + 1, p["steps"])
            if cancelled():
                pipeline._interrupt = True
            return kwargs

        generator = torch.Generator("cpu").manual_seed(p["seed"])
        try:
            result = pipe(
                p["prompt"], negative_prompt=p["negative"] or None,
                width=p["width"], height=p["height"],
                num_inference_steps=p["steps"], guidance_scale=p["guidance"],
                generator=generator, callback_on_step_end=on_step)
        except Exception as exc:
            torch.cuda.empty_cache()
            if self._is_oom(exc):
                raise EngineError("out_of_memory",
                                  "Your GPU ran out of memory. Try a smaller size or fewer steps, and close other GPU apps.")
            raise
        if cancelled():
            raise Cancelled()
        flags = getattr(result, "nsfw_content_detected", None)
        if flags and flags[0]:
            raise EngineError("filtered", "The safety filter blocked this image.")
        from PIL.PngImagePlugin import PngInfo
        meta = PngInfo()
        meta.add_text("Software", "OwnGen")
        meta.add_text("prompt", p["prompt"])
        meta.add_text("seed", str(p["seed"]))
        meta.add_text("steps", str(p["steps"]))
        result.images[0].save(target, format="PNG", pnginfo=meta)


def _torch_generate_video(self, p, target, poster, progress, cancelled, say=lambda s: None):
    torch = self.torch
    if self.vpipe is None:
        self._load_video(say)
        say("generating")
    self._activate("video")
    vpipe = self.vpipe

    def on_step(pipeline, step, timestep, kwargs):
        progress(step + 1, p["steps"])
        if cancelled():
            pipeline._interrupt = True
        return kwargs

    generator = torch.Generator("cpu").manual_seed(p["seed"])
    try:
        result = vpipe(
            p["prompt"], negative_prompt=p["negative"] or None, num_frames=FRAMES,
            width=p["width"], height=p["height"], num_inference_steps=p["steps"], guidance_scale=p["guidance"],
            generator=generator, output_type="np", callback_on_step_end=on_step, decode_chunk_size=4)
    except Exception as exc:
        torch.cuda.empty_cache()
        if self._is_oom(exc):
            raise EngineError("out_of_memory",
                              "Your GPU ran out of memory. Try a smaller video size or fewer steps, and close other GPU apps.")
        raise
    if cancelled():
        raise Cancelled()
    import numpy as np
    frames = np.asarray(result.frames[0])            # (F, H, W, 3) floats in [0, 1]
    # Same safety filter as still images, on the first, middle and last frame.
    checker = getattr(self.pipe, "safety_checker", None)
    if checker is not None:
        sample = frames[[0, len(frames) // 2, len(frames) - 1]]
        device = next(checker.parameters()).device
        _, flags = self.pipe.run_safety_checker(sample, device, torch.float16)
        if flags and any(flags):
            raise EngineError("filtered", "The safety filter blocked this video.")
    rgb = (np.clip(frames, 0, 1) * 255).round().astype("uint8")
    encode_mp4([f.tobytes() for f in rgb], p["width"], p["height"], target, p["loop"])
    from PIL import Image
    Image.fromarray(rgb[0]).save(poster, format="PNG")


TorchBackend.generate_video = _torch_generate_video


# ---------------------------------------------------------------------- loop
def main():
    backend = FakeBackend() if FAKE else TorchBackend()
    cancel_flag = threading.Event()
    inbox = queue.Queue()

    def reader():
        for line in stdin_lines():
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if msg.get("cmd") == "cancel":
                cancel_flag.set()
            else:
                inbox.put(msg)
        inbox.put({"cmd": "shutdown"})

    try:
        faulthandler.enable(file=sys.stderr)  # native crashes (e.g. in a GPU driver) leave a traceback in the log
    except Exception:
        pass
    note(f"starting (python {sys.version.split()[0]}, {'fake' if FAKE else 'torch'} backend)")
    try:
        with Watchdog():
            info = backend.info()
    except EngineError as exc:
        send({"event": "fatal", "code": exc.code, "message": exc.message})
        info = {"cuda": False, "gpu": None, "vram_mb": 0}
    limits = limits_for(info["vram_mb"])
    vlimits = video_limits_for(info["vram_mb"])
    send({"event": "ready", **info, "limits": limits, "video_limits": vlimits})
    # Start reading commands only now: the app sends none before "ready", and nothing touches stdin during startup.
    threading.Thread(target=reader, daemon=True).start()

    while True:
        msg = inbox.get()
        cmd = msg.get("cmd")
        rid = msg.get("id")
        if cmd == "shutdown":
            return
        if cmd not in ("load", "generate", "generate_video", "ping"):
            continue
        cancel_flag.clear()
        try:
            if cmd == "ping":
                send({"id": rid, "event": "pong"})
                continue
            with Watchdog():
                backend.load(lambda s: send({"id": rid, "event": "stage", "stage": s}))
            if cmd == "load":
                send({"id": rid, "event": "loaded"})
                continue
            video = cmd == "generate_video"
            params = (validate_video if video else validate)(msg.get("params") or {}, vlimits if video else limits)
            target = Path(msg["output"])
            target.parent.mkdir(parents=True, exist_ok=True)
            part = target.with_name(target.stem + ".part" + target.suffix)  # keep the extension for ffmpeg
            started = time.time()
            send({"id": rid, "event": "stage", "stage": "generating"})
            last = [0.0]

            def progress(step, total):
                now = time.time()
                if step == total or now - last[0] > 0.1:
                    last[0] = now
                    send({"id": rid, "event": "progress", "step": step, "total": total})

            try:
                if video:
                    poster = Path(msg["poster"])
                    poster.parent.mkdir(parents=True, exist_ok=True)
                    backend.generate_video(params, part, poster, progress, cancel_flag.is_set,
                                           say=lambda st: send({"id": rid, "event": "stage", "stage": st}))
                else:
                    backend.generate(params, part, progress, cancel_flag.is_set)
                if cancel_flag.is_set():
                    raise Cancelled()
                send({"id": rid, "event": "stage", "stage": "saving"})
                os.replace(part, target)
            finally:
                try:
                    part.unlink()
                except FileNotFoundError:
                    pass
            done = {"id": rid, "event": "done", "path": str(target), "seed": params["seed"],
                    "seconds": round(time.time() - started, 1)}
            if video:
                done.update(poster=msg["poster"], frames=FRAMES, fps=FPS, loop=params["loop"])
            send(done)
        except Cancelled:
            send({"id": rid, "event": "error", "code": "cancelled", "message": "Generation cancelled."})
        except EngineError as exc:
            send({"id": rid, "event": "error", "code": exc.code, "message": exc.message})
        except Exception as exc:  # unexpected: report, keep the worker alive
            traceback.print_exc()
            send({"id": rid, "event": "error", "code": "failed", "message": f"Generation failed: {exc}"})


if __name__ == "__main__":
    main()
