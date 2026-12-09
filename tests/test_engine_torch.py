"""Logic tests for the real (torch) backend using stub torch/diffusers modules.
These do NOT prove GPU inference works; that needs a real NVIDIA GPU (see docs/TESTING.md)."""
import os, sys, types, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))


class OOM(RuntimeError):
    pass


def install_stubs(vram_mb=4096, cuda=True, oom=False, nsfw=False, frame_nsfw=False):
    from PIL import Image
    torch = types.ModuleType("torch")
    torch.float16 = "fp16"
    torch.cuda = types.SimpleNamespace(
        is_available=lambda: cuda,
        get_device_properties=lambda i: types.SimpleNamespace(name="Stub GPU", total_memory=vram_mb * 1024 * 1024),
        empty_cache=lambda: None, OutOfMemoryError=OOM)

    class Gen:
        def __init__(self, dev): self.seed = None
        def manual_seed(self, s): self.seed = s; return self
    torch.Generator = Gen

    state = types.SimpleNamespace(calls=[], pipe=None)

    class Module:
        def __init__(self, name): self.name = name; self.device = "cpu"
        def to(self, d=None, dtype=None):
            if d: self.device = d
            return self
        def parameters(self): yield types.SimpleNamespace(device="cuda")

    class Pipe:
        def __init__(self):
            self._interrupt = False; self.mode = None; self.offloads = 0
            self.unet = Module("unet"); self.safety_checker = Module("safety")
            self.scheduler = types.SimpleNamespace(config={"beta_schedule": "scaled_linear"})
        def run_safety_checker(self, image, device, dtype):
            state.checked = len(image)
            return image, [frame_nsfw] * len(image)
        def set_progress_bar_config(self, **k): pass
        def enable_model_cpu_offload(self): self.mode = "offload"; self.offloads += 1
        def enable_attention_slicing(self): pass
        def enable_vae_slicing(self): pass
        def to(self, d): self.mode = d; self.unet.to(d); return self
        def __call__(self, prompt, negative_prompt=None, width=512, height=512, num_inference_steps=5,
                     guidance_scale=7.5, generator=None, callback_on_step_end=None):
            if oom:
                raise OOM("CUDA out of memory")
            state.calls.append(dict(prompt=prompt, negative=negative_prompt, seed=generator.seed))
            for i in range(num_inference_steps):
                if self._interrupt:
                    break
                callback_on_step_end(self, i, 0, {})
            return types.SimpleNamespace(images=[Image.new("RGB", (width, height), "teal")],
                                         nsfw_content_detected=[nsfw])

    diffusers = types.ModuleType("diffusers")
    class SD:
        @staticmethod
        def from_pretrained(path, **kw):
            state.pipe = Pipe(); state.kw = kw
            return state.pipe
    diffusers.StableDiffusionPipeline = SD

    import numpy as np

    class VideoPipe:
        def __init__(self, base, adapter):
            self._interrupt = False; self.mode = None; self.offloads = 0
            self.unet = Module("motion-unet"); self.base = base; self.scheduler = None
        def set_progress_bar_config(self, **k): pass
        def enable_vae_slicing(self): pass
        def enable_attention_slicing(self): pass
        def enable_model_cpu_offload(self): self.mode = "offload"; self.offloads += 1
        def to(self, d): self.mode = d; self.unet.to(d); return self
        def __call__(self, prompt, negative_prompt=None, num_frames=16, width=384, height=384, num_inference_steps=4,
                     guidance_scale=7.5, generator=None, output_type="np", callback_on_step_end=None, decode_chunk_size=16):
            if oom:
                raise OOM("CUDA out of memory")
            state.vcalls.append(dict(prompt=prompt, seed=generator.seed, frames=num_frames, chunk=decode_chunk_size, w=width, h=height))
            for i in range(num_inference_steps):
                if self._interrupt:
                    break
                callback_on_step_end(self, i, 0, {})
            frames = np.random.default_rng(1).random((1, num_frames, height, width, 3), dtype=np.float32)
            return types.SimpleNamespace(frames=frames)

    class AD:
        @staticmethod
        def from_pipe(pipe, motion_adapter=None):
            state.vpipe = VideoPipe(pipe, motion_adapter)
            return state.vpipe
    class MA:
        @staticmethod
        def from_pretrained(path, **kw): state.adapter_kw = kw; return "adapter"
    class Sched:
        @staticmethod
        def from_config(cfg, **kw): return types.SimpleNamespace(config={**cfg, **kw})
    diffusers.AnimateDiffPipeline = AD
    diffusers.MotionAdapter = MA
    diffusers.EulerAncestralDiscreteScheduler = Sched
    state.vcalls = []
    sys.modules["torch"] = torch
    sys.modules["diffusers"] = diffusers
    return state


def fresh_engine(model_dir, video_dir=None, ram_mb=16384):
    os.environ["OWNGEN_MODEL_DIR"] = str(model_dir)
    os.environ["OWNGEN_VIDEO_DIR"] = str(video_dir or model_dir.parent / "video")
    os.environ["OWNGEN_RAM_MB"] = str(ram_mb)
    os.environ.pop("OWNGEN_FAKE_ENGINE", None)
    sys.modules.pop("engine", None)
    import engine
    return engine


class TorchBackendTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        (self.tmp / "model").mkdir()
        (self.tmp / "model" / "model_index.json").write_text("{}")

    def backend(self, **stub):
        state = install_stubs(**stub)
        engine = fresh_engine(self.tmp / "model")
        return engine, engine.TorchBackend(), state

    def params(self, engine, **over):
        p = dict(prompt="a fox", width=512, height=512, steps=4, guidance=7, seed=5)
        p.update(over)
        return engine.validate(p, engine.limits_for(4096))

    def test_low_vram_uses_cpu_offload(self):
        engine, b, st = self.backend(vram_mb=4096)
        b.load(lambda s: None)
        self.assertEqual(st.pipe.mode, "offload")
        self.assertEqual(st.kw["variant"], "fp16")
        self.assertTrue(st.kw["local_files_only"])

    def test_big_gpu_stays_on_cuda(self):
        engine, b, st = self.backend(vram_mb=12288)
        b.load(lambda s: None)
        self.assertEqual(st.pipe.mode, "cuda")
        self.assertEqual(engine.limits_for(12288)["max_side"], 768)

    def test_limits_match_js(self):
        engine, _, _ = self.backend()
        self.assertEqual(engine.limits_for(4096), {"tier": "low", "max_pixels": 512 * 640, "max_side": 640})
        self.assertEqual(engine.limits_for(6144)["tier"], "standard")

    def test_generate_writes_png_with_metadata_and_seed(self):
        engine, b, st = self.backend()
        b.load(lambda s: None)
        out = self.tmp / "o.png"
        steps = []
        b.generate(self.params(engine, negative="blurry"), out, lambda s, t: steps.append(s), lambda: False)
        from PIL import Image
        img = Image.open(out)
        self.assertEqual(img.size, (512, 512))
        self.assertEqual(img.text["seed"], "5")
        self.assertEqual(st.calls[0]["seed"], 5)
        self.assertEqual(st.calls[0]["negative"], "blurry")
        self.assertEqual(steps, [1, 2, 3, 4])

    def test_cancel_interrupts_and_raises(self):
        engine, b, st = self.backend()
        b.load(lambda s: None)
        flag = {"v": False}
        def progress(step, total):
            if step == 1: flag["v"] = True
        with self.assertRaises(engine.Cancelled):
            b.generate(self.params(engine, steps=20), self.tmp / "c.png", progress, lambda: flag["v"])
        self.assertFalse((self.tmp / "c.png").exists())

    def test_out_of_memory_is_mapped(self):
        engine, b, _ = self.backend(oom=True)
        b.load(lambda s: None)
        with self.assertRaises(engine.EngineError) as c:
            b.generate(self.params(engine), self.tmp / "x.png", lambda *a: None, lambda: False)
        self.assertEqual(c.exception.code, "out_of_memory")

    def test_safety_filter_is_reported(self):
        engine, b, _ = self.backend(nsfw=True)
        b.load(lambda s: None)
        with self.assertRaises(engine.EngineError) as c:
            b.generate(self.params(engine), self.tmp / "x.png", lambda *a: None, lambda: False)
        self.assertEqual(c.exception.code, "filtered")
        self.assertFalse((self.tmp / "x.png").exists())

    def test_no_cuda_and_missing_model(self):
        engine, b, _ = self.backend(cuda=False)
        with self.assertRaises(engine.EngineError) as c:
            b.load(lambda s: None)
        self.assertEqual(c.exception.code, "cuda_unavailable")
        (self.tmp / "model" / "model_index.json").unlink()
        engine, b, _ = self.backend()
        with self.assertRaises(engine.EngineError) as c:
            b.load(lambda s: None)
        self.assertEqual(c.exception.code, "model_missing")

    def test_missing_libraries_are_reported(self):
        for m in ("torch", "diffusers"):
            sys.modules[m] = None  # makes import raise ImportError
        engine = fresh_engine(self.tmp / "model")
        with self.assertRaises(engine.EngineError) as c:
            engine.TorchBackend().info()
        self.assertEqual(c.exception.code, "libs_missing")

    def test_validate_bounds(self):
        engine, _, _ = self.backend()
        lim = engine.limits_for(4096)
        for bad in (dict(prompt=""), dict(steps=0), dict(guidance=99), dict(width=100), dict(width=513),
                    dict(width=768, height=768), dict(seed=-1)):
            with self.assertRaises(engine.EngineError):
                engine.validate({**dict(prompt="x", width=512, height=512), **bad}, lim)


class TorchVideoTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        (self.tmp / "model").mkdir(); (self.tmp / "model" / "model_index.json").write_text("{}")
        (self.tmp / "video").mkdir(); (self.tmp / "video" / "config.json").write_text("{}")

    def backend(self, ram_mb=16384, **stub):
        state = install_stubs(**stub)
        engine = fresh_engine(self.tmp / "model", self.tmp / "video", ram_mb)
        b = engine.TorchBackend()
        b.load(lambda s: None)
        return engine, b, state

    def vparams(self, engine, vram=4096, **over):
        p = dict(prompt="waves", width=384, height=384, steps=3, guidance=7.5, seed=9, loop=False)
        p.update(over)
        return engine.validate_video(p, engine.video_limits_for(vram))

    def run_video(self, engine, b, p, cancelled=lambda: False, progress=lambda s, t: None):
        out, poster = self.tmp / "v.mp4", self.tmp / "poster.png"
        b.generate_video(p, out, poster, progress, cancelled)
        return out, poster

    def test_video_writes_mp4_and_poster_with_motion_adapter(self):
        engine, b, st = self.backend()
        out, poster = self.run_video(engine, b, self.vparams(engine))
        self.assertEqual(out.read_bytes()[4:8], b"ftyp")
        from PIL import Image
        with Image.open(poster) as im:
            self.assertEqual(im.size, (384, 384))
        call = st.vcalls[0]
        self.assertEqual((call["seed"], call["frames"], call["w"]), (9, 16, 384))
        self.assertLessEqual(call["chunk"], 4, "VAE decodes in small chunks to save memory")
        self.assertEqual(st.vpipe.scheduler.config["beta_schedule"], "linear")
        self.assertEqual(st.checked, 3, "safety checker sees first, middle, last frame")

    def test_low_vram_rearms_offload_when_switching_modes(self):
        engine, b, st = self.backend()
        img_offloads = st.pipe.offloads
        self.run_video(engine, b, self.vparams(engine))
        self.assertEqual(st.vpipe.offloads, 1)
        b.generate(dict(prompt="x", negative="", width=512, height=512, steps=2, guidance=7, seed=1),
                   self.tmp / "i.png", lambda *a: None, lambda: False)
        self.assertEqual(st.pipe.offloads, img_offloads + 1, "image pipeline offload re-armed")
        self.run_video(engine, b, self.vparams(engine))
        self.assertEqual(st.vpipe.offloads, 2)

    def test_big_gpu_moves_inactive_unet_off_gpu(self):
        engine, b, st = self.backend(vram_mb=12288)
        self.run_video(engine, b, self.vparams(engine, vram=12288, width=640, height=384))
        self.assertEqual(st.pipe.unet.device, "cpu")
        self.assertEqual(st.vpipe.unet.device, "cuda")
        b.generate(dict(prompt="x", negative="", width=512, height=512, steps=2, guidance=7, seed=1),
                   self.tmp / "i.png", lambda *a: None, lambda: False)
        self.assertEqual(st.vpipe.unet.device, "cpu")
        self.assertEqual(st.pipe.unet.device, "cuda")

    def test_low_ram_frees_video_pipeline_when_back_to_images(self):
        engine, b, st = self.backend(ram_mb=8192)
        self.run_video(engine, b, self.vparams(engine))
        self.assertIsNotNone(b.vpipe)
        b.generate(dict(prompt="x", negative="", width=512, height=512, steps=2, guidance=7, seed=1),
                   self.tmp / "i.png", lambda *a: None, lambda: False)
        self.assertIsNone(b.vpipe)

    def test_safety_filter_blocks_video(self):
        engine, b, _ = self.backend(frame_nsfw=True)
        with self.assertRaises(engine.EngineError) as c:
            self.run_video(engine, b, self.vparams(engine))
        self.assertEqual(c.exception.code, "filtered")
        self.assertFalse((self.tmp / "v.mp4").exists())

    def test_video_cancel_and_oom(self):
        engine, b, _ = self.backend()
        flag = {"v": False}
        with self.assertRaises(engine.Cancelled):
            self.run_video(engine, b, self.vparams(engine, steps=20), cancelled=lambda: flag["v"],
                           progress=lambda s, t: flag.update(v=True))
        engine, b, _ = self.backend(oom=True)
        with self.assertRaises(engine.EngineError) as c:
            self.run_video(engine, b, self.vparams(engine))
        self.assertEqual(c.exception.code, "out_of_memory")

    def test_missing_video_addon(self):
        engine, b, _ = self.backend()
        (self.tmp / "video" / "config.json").unlink()
        with self.assertRaises(engine.EngineError) as c:
            self.run_video(engine, b, self.vparams(engine))
        self.assertEqual(c.exception.code, "video_missing")

    def test_video_limits_and_validation(self):
        engine, _, _ = self.backend()
        self.assertEqual(engine.video_limits_for(4096), {"tier": "low", "max_pixels": 512 * 384, "max_side": 512})
        self.assertEqual(engine.video_limits_for(8192)["max_side"], 640)
        with self.assertRaises(engine.EngineError):
            self.vparams(engine, width=512, height=512)
        with self.assertRaises(engine.EngineError):
            self.vparams(engine, steps=51)

    def test_loop_pingpong_frame_count(self):
        engine, _, _ = self.backend()
        sent = []
        import imageio_ffmpeg
        real = imageio_ffmpeg.write_frames
        def spy(*a, **k):
            g = real(*a, **k)
            class W:
                def send(self, x):
                    if x is not None: sent.append(1)
                    return g.send(x)
                def close(self): g.close()
            return W()
        imageio_ffmpeg.write_frames = spy
        try:
            frames = [bytes(8 * 8 * 3)] * 16
            engine.encode_mp4(frames, 8, 8, self.tmp / "l.mp4", loop=True)
        finally:
            imageio_ffmpeg.write_frames = real
        self.assertEqual(len(sent), 16 + 14)


class StartupTests(unittest.TestCase):
    """The Windows startup hang: never leave a blocking read pending on stdin, start reading only after ready."""

    def engine(self):
        tmp = Path(tempfile.mkdtemp())
        return fresh_engine(tmp / "model")

    def test_poll_lines_reads_only_when_data_is_waiting(self):
        eng = self.engine()
        chunks = [0, 0, b'{"cmd": "lo', 0, b'ad", "id": 1}\n{"cmd":', b' "cancel"}\n{"cmd": "x"}', OSError(109, "broken pipe")]
        sleeps, reads = [], []

        def peek():
            c = chunks[0]
            if isinstance(c, Exception):
                raise c
            return len(c) if c else 0

        def read(n):
            c = chunks.pop(0)
            reads.append(n)
            self.assertEqual(n, len(c))  # never asks for more than is waiting, so ReadFile cannot block
            return c

        def sleep(t):
            sleeps.append(t)
            chunks.pop(0)

        lines = list(eng.poll_lines(peek, read, sleep=sleep))
        self.assertEqual(lines, ['{"cmd": "load", "id": 1}', '{"cmd": "cancel"}', '{"cmd": "x"}'])
        self.assertEqual(len(sleeps), 3)

    def test_poll_lines_ends_on_empty_read(self):
        eng = self.engine()
        data = [b"a\n", b""]
        self.assertEqual(list(eng.poll_lines(lambda: 1, lambda n: data.pop(0), sleep=lambda t: None)), ["a"])

    def test_reader_starts_only_after_ready(self):
        eng = self.engine()
        order = []

        class Backend:
            def info(self):
                order.append("info")
                return {"cuda": True, "gpu": "Test GPU", "vram_mb": 4096}

        def lines():
            order.append("reader")
            yield '{"cmd": "shutdown"}'

        real = (eng.send, eng.stdin_lines, eng.TorchBackend)
        eng.send = lambda obj: order.append(obj.get("event"))
        eng.stdin_lines = lines
        eng.TorchBackend = Backend
        try:
            eng.main()
        finally:
            eng.send, eng.stdin_lines, eng.TorchBackend = real
        self.assertEqual(order[:3], ["info", "ready", "reader"])

    def test_watchdog_dumps_stacks_when_stuck(self):
        import subprocess
        code = ("import sys, time; sys.path.insert(0, %r); import engine\n"
                "def stuck_here():\n    time.sleep(1.6)\n"
                "with engine.Watchdog(1):\n    stuck_here()\n") % str(ROOT)
        r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=30,
                           env={**os.environ, "OWNGEN_FAKE_ENGINE": "1"})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("stuck_here", r.stderr)

    def test_watchdog_is_silent_when_not_stuck(self):
        import subprocess
        code = ("import sys, time; sys.path.insert(0, %r); import engine\n"
                "with engine.Watchdog(1):\n    pass\ntime.sleep(1.5)\n") % str(ROOT)
        r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=30,
                           env={**os.environ, "OWNGEN_FAKE_ENGINE": "1"})
        self.assertEqual(r.stderr.strip(), "")


if __name__ == "__main__":
    unittest.main()
