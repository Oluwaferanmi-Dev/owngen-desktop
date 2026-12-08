"""OwnGen generation worker.

A long-lived process that speaks newline-delimited JSON on stdin/stdout.
Anything printed by libraries goes to stderr; stdout is reserved for protocol.

Requests (stdin), one JSON object per line:
  {"id": 1, "cmd": "load"}
  {"id": 2, "cmd": "generate", "params": {...}, "output": "C:/path/out.png"}
  {"cmd": "cancel"}
  {"cmd": "shutdown"}

Events (stdout):
  {"event": "ready", "cuda": true, "gpu": "...", "vram_mb": 4096, "limits": {...}}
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
import zlib
import struct
from pathlib import Path

PROTO = sys.stdout
sys.stdout = sys.stderr  # keep library chatter off the protocol channel

FAKE = os.environ.get("OWNGEN_FAKE_ENGINE") == "1"
MODEL_DIR = Path(os.environ.get("OWNGEN_MODEL_DIR", "model"))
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


# ---------------------------------------------------------------- real backend
class TorchBackend:
    def __init__(self):
        self.torch = None
        self.pipe = None

    def _import(self):
        try:
            import torch  # noqa: F401
            import diffusers  # noqa: F401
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
        if not torch.cuda.is_available():
            return {"cuda": False, "gpu": None, "vram_mb": 0}
        props = torch.cuda.get_device_properties(0)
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
        from diffusers import StableDiffusionPipeline
        try:
            pipe = StableDiffusionPipeline.from_pretrained(
                str(MODEL_DIR), local_files_only=True, use_safetensors=True,
                torch_dtype=torch.float16, variant="fp16")
            pipe.set_progress_bar_config(disable=True)
            vram_mb = self.info()["vram_mb"]
            if vram_mb < LOW_VRAM_MB:
                pipe.enable_model_cpu_offload()
                pipe.enable_attention_slicing()
                pipe.enable_vae_slicing()
            else:
                pipe.to("cuda")
        except EngineError:
            raise
        except Exception as exc:
            if self._is_oom(exc):
                raise EngineError("out_of_memory", "Not enough GPU memory to load the model.")
            raise EngineError("model_invalid", f"The model could not be loaded ({exc}). Re-run setup to repair it.")
        self.pipe = pipe

    def _is_oom(self, exc):
        torch = self.torch
        return isinstance(exc, torch.cuda.OutOfMemoryError) or "out of memory" in str(exc).lower()

    def generate(self, p, target, progress, cancelled):
        torch = self.torch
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


# ---------------------------------------------------------------------- loop
def main():
    backend = FakeBackend() if FAKE else TorchBackend()
    cancel_flag = threading.Event()
    inbox = queue.Queue()

    def reader():
        for line in sys.stdin:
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

    threading.Thread(target=reader, daemon=True).start()

    try:
        info = backend.info()
    except EngineError as exc:
        send({"event": "fatal", "code": exc.code, "message": exc.message})
        info = {"cuda": False, "gpu": None, "vram_mb": 0}
    limits = limits_for(info["vram_mb"])
    send({"event": "ready", **info, "limits": limits})

    while True:
        msg = inbox.get()
        cmd = msg.get("cmd")
        rid = msg.get("id")
        if cmd == "shutdown":
            return
        if cmd not in ("load", "generate", "ping"):
            continue
        cancel_flag.clear()
        try:
            if cmd == "ping":
                send({"id": rid, "event": "pong"})
                continue
            backend.load(lambda s: send({"id": rid, "event": "stage", "stage": s}))
            if cmd == "load":
                send({"id": rid, "event": "loaded"})
                continue
            params = validate(msg.get("params") or {}, limits)
            target = Path(msg["output"])
            target.parent.mkdir(parents=True, exist_ok=True)
            part = target.with_name(target.name + ".part")
            started = time.time()
            send({"id": rid, "event": "stage", "stage": "generating"})
            last = [0.0]

            def progress(step, total):
                now = time.time()
                if step == total or now - last[0] > 0.1:
                    last[0] = now
                    send({"id": rid, "event": "progress", "step": step, "total": total})

            try:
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
            send({"id": rid, "event": "done", "path": str(target), "seed": params["seed"],
                  "seconds": round(time.time() - started, 1)})
        except Cancelled:
            send({"id": rid, "event": "error", "code": "cancelled", "message": "Generation cancelled."})
        except EngineError as exc:
            send({"id": rid, "event": "error", "code": exc.code, "message": exc.message})
        except Exception as exc:  # unexpected: report, keep the worker alive
            traceback.print_exc()
            send({"id": rid, "event": "error", "code": "failed", "message": f"Generation failed: {exc}"})


if __name__ == "__main__":
    main()
