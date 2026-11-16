import os
from pathlib import Path
import sys


def generate(prompt, target):
    import torch
    from diffusers import StableDiffusionPipeline
    if not torch.cuda.is_available():
        raise RuntimeError("CUDA is unavailable. Check the NVIDIA driver and run Setup.cmd.")
    pipeline = StableDiffusionPipeline.from_pretrained(
        "model", local_files_only=True, use_safetensors=True,
        torch_dtype=torch.float16, variant="fp16",
    )
    pipeline.enable_model_cpu_offload()
    pipeline.enable_attention_slicing()
    result = pipeline(prompt, height=512, width=512, num_inference_steps=20)
    if result.nsfw_content_detected and result.nsfw_content_detected[0]:
        raise RuntimeError("The model flagged this image. Try a different prompt.")
    temporary = target.with_suffix(".part")
    try:
        result.images[0].save(temporary, format="PNG")
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    try:
        generate(sys.stdin.read().strip(), Path(sys.argv[1]))
    except ImportError:
        print("GPU libraries are missing. Run Setup.cmd.")
        sys.exit(1)
    except Exception as exc:
        print(str(exc))
        sys.exit(1)
