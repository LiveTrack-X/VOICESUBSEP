"""Prepare a pinned, local-only Transcribe 2 snapshot for the optional runtime."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile


def write_ready(path: Path, value: dict) -> None:
    with NamedTemporaryFile(dir=path.parent, suffix=".tmp", delete=False) as output:
        staging = Path(output.name)
        output.write(json.dumps(value).encode("utf-8"))
    try:
        staging.replace(path)
    finally:
        staging.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=("nano", "full"), required=True)
    parser.add_argument("--device", choices=("cpu", "cuda"), required=True)
    args = parser.parse_args()

    # Only the setup step communicates with the model hub. Invoke this script
    # with the separate interpreter and load the worker's own inventory.
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
    from voicesubsep.cohere_local import MODEL_FILES, MODEL_SPECS

    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    import torch
    import torchaudio
    import transformers
    from huggingface_hub import snapshot_download
    from transformers import CohereAsrV2ForConditionalGeneration, CohereAsrV2Processor

    if transformers.__version__ != "5.27.0" or not callable(torchaudio.functional.forced_align):
        raise RuntimeError("Transcribe 2 requires Transformers 5.27.0 and TorchAudio forced alignment.")
    if args.device == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA is not available in the Cohere runtime. Run setup with -Device cpu.")

    app_data = Path(os.environ["LOCALAPPDATA"]) / "VOICESUBSEP"
    runtime = app_data / "runtime" / "cohere-transcribe-2"
    if Path(sys.prefix).resolve() != runtime.resolve():
        raise RuntimeError("Run setup-cohere.ps1 to use the isolated Cohere interpreter.")
    if CohereAsrV2ForConditionalGeneration.config_class.model_type != "cohere_asr_v2":
        raise RuntimeError("Transcribe 2 model registration is unavailable.")
    write_ready(runtime / "ready.json", {
        "transformers": transformers.__version__,
        "device": args.device,
        "basePython": str(Path(sys._base_executable).resolve()),
    })
    spec = MODEL_SPECS[args.model]
    model_dir = app_data / "models" / "cohere-transcribe-2" / args.model
    snapshot_download(spec["repo"], revision=spec["revision"], local_dir=model_dir,
                      allow_patterns=MODEL_FILES, token=False, max_workers=4)
    weights = model_dir / "model.safetensors"
    with weights.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    if weights.stat().st_size != spec["size"] or digest != spec["sha256"]:
        raise RuntimeError("The Transcribe 2 weights do not match the pinned release.")
    if any(not (model_dir / name).is_file() for name in MODEL_FILES):
        raise RuntimeError("The Transcribe 2 snapshot is incomplete.")
    # Check the tokenizer and alignment assets before marking the model as ready.
    CohereAsrV2Processor.from_pretrained(model_dir, local_files_only=True)
    write_ready(model_dir / "ready.json", {"revision": spec["revision"], "sha256": digest})
    print(f"Transcribe 2 {args.model} is ready for offline analysis ({args.device}).")


if __name__ == "__main__":
    main()
