"""Optional 16 kHz two-speaker inference with pinned ClearVoice code and weights.

Only the setup script installs the model implementation. Runtime preparation
accepts a single checkpoint and never downloads Python, YAML or custom ops.
"""
from __future__ import annotations

import importlib
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace

from . import overlap_model_cache as cache
from .inference import _checkpoint

MODEL_ID = "alibabasglab/MossFormer2_SS_16K"
REVISION = "407cb030cd66340918ebb6c8cc63b18f8592cdbe"
CHECKPOINT = "last_best_checkpoint.pt"
MANIFEST = (670353271, "00a3a48bda492db1e829b85dd443f8f43a43039a3e90f1a24962ea9caf14a11a")
SAMPLE_RATE = 16000


def _runtime():
    # ClearVoice's full pipeline pins different librosa and NumPy versions.
    # Only the self-contained separation package is on the build path.
    root = Path(sys.prefix) / "voicesubsep-moss-0.1.2" / "clearvoice" / "models"
    source = not getattr(sys, "frozen", False)
    try:
        if source:
            if not (root / "mossformer2_ss" / "mossformer2.py").is_file():
                raise ImportError("Missing optional separation runtime")
            sys.path.insert(0, str(root))
        try:
            torch = importlib.import_module("torch")
            implementation = importlib.import_module("mossformer2_ss.mossformer2")
        finally:
            if source and str(root) in sys.path:
                sys.path.remove(str(root))
        if source and not Path(implementation.__file__).resolve().is_relative_to(root.resolve()):
            raise ImportError("Unexpected separation module path")
        return torch, implementation.MossFormer2_SS_16K
    except Exception as exc:
        raise RuntimeError("MossFormer2 실행환경이 필요합니다. 음성 보완 도구가 포함된 버전을 사용하세요.") from exc


def _path() -> Path:
    return cache.model_directory().parent / REVISION / CHECKPOINT


def model_status():
    try:
        _runtime()
    except RuntimeError as exc:
        return {"runtimeAvailable": False, "ready": False, "issue": str(exc)}
    ready = cache.valid_checkpoint(_path(), MANIFEST)
    return {"runtimeAvailable": True, "ready": ready,
            "issue": None if ready else "MossFormer2 모델 준비가 필요합니다."}


def require_model():
    path = _path()
    if not cache.valid_checkpoint(path, MANIFEST):
        raise RuntimeError("MossFormer2 모델 준비가 필요합니다.")
    return path.resolve()


def _download(staging: Path):
    from huggingface_hub import hf_hub_download
    return Path(hf_hub_download(MODEL_ID, filename=CHECKPOINT, revision=REVISION,
                                local_dir=str(staging), token=False))


def prepare_model(*, progress, cancelled):
    _checkpoint(cancelled)
    _runtime()
    path = _path()
    if not cache.valid_checkpoint(path, MANIFEST):
        if any(os.environ.get(key, "").strip().upper() in {"1", "TRUE", "ON", "YES"}
               for key in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE")):
            raise RuntimeError("오프라인 모드입니다. 온라인에서 겹침 분리 모델 준비를 완료하세요.")
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".mossformer-", dir=path.parent.parent) as temp:
            staging = Path(temp)
            progress("MossFormer2 모델 다운로드", .05)
            downloaded = _download(staging)
            _checkpoint(cancelled)
            progress("MossFormer2 모델 검증", .63)
            if downloaded.resolve() != (staging / CHECKPOINT).resolve() or not cache.valid_checkpoint(downloaded, MANIFEST):
                raise RuntimeError("MossFormer2 모델 무결성 검증에 실패했습니다.")
            _checkpoint(cancelled)
            os.replace(downloaded, path)
    _checkpoint(cancelled)
    require_model()
    return {"runtimeAvailable": True, "ready": True, "issue": None, "model": MODEL_ID, "revision": REVISION}


def load_separator(path: Path, cancelled):
    torch, network = _runtime()
    _checkpoint(cancelled)
    config = SimpleNamespace(encoder_kernel_size=16, encoder_embedding_dim=512, num_spks=2,
                             mossformer_sequence_dim=512, num_mossformer_layer=24)
    model = network(config).model
    _checkpoint(cancelled)
    state = torch.load(path, map_location="cpu", weights_only=True)["model"]
    model.load_state_dict(state, strict=True)
    _checkpoint(cancelled)
    return torch, model.eval()


def separate(samples, path: Path, cancelled):
    import numpy as np
    if samples.ndim != 1 or not 2 * SAMPLE_RATE <= len(samples) <= 20 * SAMPLE_RATE or not np.isfinite(samples).all():
        raise ValueError("MossFormer2는 원본의 2~20초 구간을 사용합니다.")
    # Match the ClearVoice active-sample normalization. One pass prevents
    # speaker swaps at independently processed chunk boundaries.
    power = samples ** 2
    active = power[power > power.mean()]
    rms = float(np.sqrt(active.mean() if len(active) else power.mean()))
    if rms <= 1 / 32768:
        raise ValueError("선택 구간이 무음이거나 유효한 음성 샘플이 없습니다.")
    scale = 10 ** (-25 / 20) / rms
    torch, model = load_separator(path, cancelled)
    with torch.inference_mode():
        outputs = model(torch.from_numpy(np.float32(samples * scale)).unsqueeze(0))
    _checkpoint(cancelled)
    return torch.stack([stream.reshape(-1) for stream in outputs], dim=1).cpu().numpy() / scale
