"""Regenerate model-manifest.json from the pinned Hugging Face revision.

Usage: python3 tools/make-manifest.py
Large files use the sha256 published by Hugging Face (LFS oid). Small files are
downloaded and hashed here. Review the diff before committing.
"""
import hashlib, json, sys, urllib.request

REPO = "stable-diffusion-v1-5/stable-diffusion-v1-5"
REV = "451f4fe16113bff5a5d2269ed5ad43b0592e9a14"
WANTED = [
    "model_index.json",
    "feature_extractor/preprocessor_config.json",
    "scheduler/scheduler_config.json",
    "tokenizer/merges.txt", "tokenizer/special_tokens_map.json",
    "tokenizer/tokenizer_config.json", "tokenizer/vocab.json",
    "safety_checker/config.json", "text_encoder/config.json",
    "unet/config.json", "vae/config.json",
    "safety_checker/model.fp16.safetensors",
    "text_encoder/model.fp16.safetensors",
    "unet/diffusion_pytorch_model.fp16.safetensors",
    "vae/diffusion_pytorch_model.fp16.safetensors",
]
base = f"https://huggingface.co/{REPO}"
tree = json.load(urllib.request.urlopen(f"https://huggingface.co/api/models/{REPO}/tree/{REV}?recursive=true"))
info = {t["path"]: t for t in tree if t["type"] == "file"}
files = []
for path in WANTED:
    t = info[path]
    oid = (t.get("lfs") or {}).get("oid")
    if not oid:
        data = urllib.request.urlopen(f"{base}/resolve/{REV}/{path}").read()
        oid = hashlib.sha256(data).hexdigest()
        assert len(data) == t["size"], path
    files.append({"path": path, "size": t["size"], "sha256": oid})
json.dump({"repo": REPO, "revision": REV, "url": f"{base}/resolve/{REV}/",
           "license": "CreativeML Open RAIL-M", "files": files},
          open("model-manifest.json", "w"), indent=1)
print(sum(f["size"] for f in files) / 1e9, "GB,", len(files), "files")
