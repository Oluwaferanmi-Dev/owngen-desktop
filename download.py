from huggingface_hub import snapshot_download
snapshot_download("stable-diffusion-v1-5/stable-diffusion-v1-5",
    revision="451f4fe16113bff5a5d2269ed5ad43b0592e9a14", local_dir="model",
    allow_patterns=["model_index.json","scheduler/*.json","tokenizer/*","feature_extractor/*.json",
                    "*/config.json","*/*.fp16.safetensors","LICENSE*"])
