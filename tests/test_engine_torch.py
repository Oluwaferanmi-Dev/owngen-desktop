"""Logic tests for the real (torch) backend using stub torch/diffusers modules.
These do NOT prove GPU inference works; that needs a real NVIDIA GPU (see docs/TESTING.md)."""
import os, sys, types, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))


class OOM(RuntimeError):
    pass


def install_stubs(vram_mb=4096, cuda=True, oom=False, nsfw=False):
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

    class Pipe:
        def __init__(self): self._interrupt = False; self.mode = None
        def set_progress_bar_config(self, **k): pass
        def enable_model_cpu_offload(self): self.mode = "offload"
        def enable_attention_slicing(self): pass
        def enable_vae_slicing(self): pass
        def to(self, d): self.mode = d; return self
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
    sys.modules["torch"] = torch
    sys.modules["diffusers"] = diffusers
    return state


def fresh_engine(model_dir):
    os.environ["OWNGEN_MODEL_DIR"] = str(model_dir)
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


if __name__ == "__main__":
    unittest.main()
