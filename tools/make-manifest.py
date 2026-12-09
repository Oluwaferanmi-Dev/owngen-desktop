"""Regenerate model-manifest.json and video-manifest.json from pinned Hugging Face revisions.

Usage: python3 tools/make-manifest.py [model-manifest.json|video-manifest.json]
Large files use the sha256 published by Hugging Face (LFS oid). Small files are
downloaded and hashed here. Review the diff before committing.
"""
import hashlib, json, sys, urllib.request

SPECS = [
    dict(out="model-manifest.json", repo="stable-diffusion-v1-5/stable-diffusion-v1-5",
         rev="451f4fe16113bff5a5d2269ed5ad43b0592e9a14", license="CreativeML Open RAIL-M", wanted=[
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
    ]),
    dict(out="video-manifest.json", repo="guoyww/animatediff-motion-adapter-v1-5-3",
         rev=None, license="AnimateDiff (Apache-2.0 code; confirm weights licence)", wanted=[
        "config.json", "diffusion_pytorch_model.safetensors",
    ]),
]


def build(spec):
    repo, rev = spec["repo"], spec["rev"]
    api = f"https://huggingface.co/api/models/{repo}"
    if rev is None:  # pin the current head commit
        rev = json.load(urllib.request.urlopen(api))["sha"]
    base = f"https://huggingface.co/{repo}"
    tree = json.load(urllib.request.urlopen(f"{api}/tree/{rev}?recursive=true"))
    info = {t["path"]: t for t in tree if t["type"] == "file"}
    files = []
    for path in spec["wanted"]:
        t = info[path]
        oid = (t.get("lfs") or {}).get("oid")
        if not oid:
            data = urllib.request.urlopen(f"{base}/resolve/{rev}/{path}").read()
            oid = hashlib.sha256(data).hexdigest()
            assert len(data) == t["size"], path
        files.append({"path": path, "size": t["size"], "sha256": oid})
    json.dump({"repo": repo, "revision": rev, "url": f"{base}/resolve/{rev}/",
               "license": spec["license"], "files": files}, open(spec["out"], "w"), indent=1)
    print(spec["out"], round(sum(f["size"] for f in files) / 1e9, 2), "GB,", len(files), "files, rev", rev[:10])


only = sys.argv[1:]
for spec in SPECS:
    if not only or spec["out"] in only:
        build(spec)
