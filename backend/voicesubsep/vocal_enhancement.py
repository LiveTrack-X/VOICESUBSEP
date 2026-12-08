"""Opt-in Hybrid Demucs vocal extraction with a source-length 48 kHz output."""
from __future__ import annotations

from functools import lru_cache
import hashlib
import importlib.util
import os
from pathlib import Path
import struct
import tempfile
import threading
import time
from urllib.request import urlopen

from .model_cache import _local_model_root
from .vst_host import VSTCancelled, _pcm_wav_info, _pcm_wav_layout


MODEL_ID = "hdemucs-high-musdb-plus"
MODEL_FILE = "hdemucs_high_trained.pt"
MODEL_URL = f"https://download.pytorch.org/torchaudio/models/{MODEL_FILE}"
MODEL_BYTES = 334697255
MODEL_SHA256 = "a004b2790d73ffeaa535db458a1a79b539dfdbafbccc31f275d07e632ebd7816"
SAMPLE_RATE = 48000
MODEL_SAMPLE_RATE = 44100
SOURCES = ["drums", "bass", "other", "vocals"]
CHUNK_FRAMES = 6 * SAMPLE_RATE
OVERLAP_FRAMES = SAMPLE_RATE
_prepare_lock = threading.Lock()


def validate_vocal_enhancement(value: object) -> dict:
    if not isinstance(value, dict) or value != {"engine": "demucs"}:
        raise ValueError("Vocal enhancement must select the built-in Demucs model.")
    return {"engine": "demucs"}


def model_path() -> Path:
    return _local_model_root().parent / "demucs" / MODEL_FILE


def _signature(path: Path) -> tuple:
    stat = path.stat()
    return stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns, stat.st_dev, stat.st_ino


@lru_cache(maxsize=4)
def _verified_weights(path: Path, signature: tuple) -> bool:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(2 * 1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest() == MODEL_SHA256 and _signature(path) == signature


def _valid_weights(path: Path) -> bool:
    try:
        if path.is_symlink() or not path.is_file():
            return False
        signature = _signature(path)
        return signature[0] == MODEL_BYTES and _verified_weights(path, signature)
    except OSError:
        return False


def _runtime_available() -> bool:
    try:
        return all(importlib.util.find_spec(name) is not None for name in ("torch", "torchaudio"))
    except (ImportError, ValueError):
        return False


def vocal_enhancement_status() -> dict:
    available = _runtime_available()
    ready = available and _valid_weights(model_path())
    issue = None
    if not available:
        issue = "Demucs에는 PyTorch와 TorchAudio가 필요합니다. docs/VST-CHAIN.md의 설치 안내를 확인하세요."
    elif not ready:
        issue = "Demucs 모델을 준비한 뒤 보컬 강화를 실행하세요."
    return {"engine": "demucs", "model": MODEL_ID, "modelBytes": MODEL_BYTES,
            "available": available, "ready": ready, "issue": issue}


def require_model() -> Path:
    status = vocal_enhancement_status()
    if not status["ready"]:
        raise RuntimeError(status["issue"])
    return model_path()


def prepare_model() -> dict:
    """Download only on user request and promote only the complete official asset."""
    if not _prepare_lock.acquire(blocking=False):
        raise RuntimeError("Demucs 모델을 이미 준비하고 있습니다.")
    try:
        status = vocal_enhancement_status()
        if status["ready"]:
            return status
        if not status["available"]:
            raise RuntimeError(status["issue"])
        if any(os.environ.get(name, "").strip().upper() in {"1", "ON", "YES", "TRUE"}
               for name in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE")):
            raise RuntimeError("오프라인 모드에서 Demucs 모델을 다운로드할 수 없습니다.")
        target = model_path()
        target.parent.mkdir(parents=True, exist_ok=True)
        deadline = time.monotonic() + 15 * 60
        with tempfile.TemporaryDirectory(prefix="demucs-prepare-", dir=target.parent) as directory:
            staged = Path(directory) / MODEL_FILE
            received = 0
            try:
                with urlopen(MODEL_URL, timeout=30) as response, staged.open("xb") as output:
                    if response.geturl() != MODEL_URL:
                        raise RuntimeError("Demucs 모델의 공식 다운로드 주소가 변경되었습니다.")
                    while block := response.read(256 * 1024):
                        received += len(block)
                        if received > MODEL_BYTES or time.monotonic() > deadline:
                            raise RuntimeError("Demucs 모델 다운로드가 크기 또는 시간 제한을 넘었습니다.")
                        output.write(block)
            except OSError as error:
                raise RuntimeError("Demucs 모델 다운로드가 완료되지 않았습니다. 연결과 디스크 공간을 확인하세요.") from error
            if not _valid_weights(staged):
                raise RuntimeError("Demucs 모델의 크기 또는 SHA-256이 공식 파일과 일치하지 않습니다.")
            os.replace(staged, target)
        return vocal_enhancement_status()
    finally:
        _prepare_lock.release()


def _load_model(device: str):
    weights = require_model()
    try:
        import torch
        import torchaudio

        model = torchaudio.models.hdemucs_high(sources=SOURCES)
    except (ImportError, OSError, AttributeError) as error:
        raise RuntimeError("설치된 PyTorch/TorchAudio에서 Hybrid Demucs를 불러올 수 없습니다.") from error
    if device == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("Demucs에서 선택한 CUDA 장치를 사용할 수 없습니다. CPU를 선택해 다시 시도하세요.")
    # Match the official pipeline's constructor and load only its local tensor
    # state. The public get_model helper would also try a network download.
    model.load_state_dict(torch.load(weights, weights_only=True, map_location="cpu"), strict=True)
    return torch, torchaudio, model.eval().to(device)


def _wav_header(info: dict) -> bytes:
    channels = info["channels"]
    frame_bytes = channels * 2
    frames = info["inputFrames"]
    data_bytes = frames * frame_bytes
    fmt = struct.pack("<4sIHHIIHH", b"fmt ", 16, 1, channels, SAMPLE_RATE,
                      SAMPLE_RATE * frame_bytes, frame_bytes, 16)
    if data_bytes + 36 <= 0xffffffff:
        return struct.pack("<4sI4s", b"RIFF", data_bytes + 36, b"WAVE") + fmt + struct.pack("<4sI", b"data", data_bytes)
    return (struct.pack("<4sI4s4sIQQQI", b"RF64", 0xffffffff, b"WAVE", b"ds64", 28,
                        data_bytes + 72, data_bytes, frames, 0)
            + fmt + struct.pack("<4sI", b"data", 0xffffffff))


def _checkpoint(cancelled) -> None:
    if cancelled():
        raise VSTCancelled("Demucs 보컬 강화를 중지했습니다.")


def _separate_stream(reader, writer, info, torch, torchaudio, model, device, cancelled, progress):
    frames, channels = info["inputFrames"], info["channels"]
    frame_bytes = channels * 2
    step = CHUNK_FRAMES - OVERLAP_FRAMES
    forward = torchaudio.transforms.Resample(SAMPLE_RATE, MODEL_SAMPLE_RATE).to(device)
    backward = torchaudio.transforms.Resample(MODEL_SAMPLE_RATE, SAMPLE_RATE).to(device)
    fade = torch.linspace(0, 1, OVERLAP_FRAMES, device=device)
    offset, pcm_tail, vocals_tail = 0, b"", None
    with torch.inference_mode():
        while offset < frames:
            _checkpoint(cancelled)
            valid = min(CHUNK_FRAMES, frames - offset)
            # Only one chunk and its overlap are kept in RAM, even for RF64.
            pcm = pcm_tail + reader.read(valid * frame_bytes - len(pcm_tail))
            if len(pcm) != valid * frame_bytes:
                raise RuntimeError("Demucs 입력 오디오가 처리 중 잘렸습니다.")
            signal = torch.frombuffer(bytearray(pcm), dtype=torch.int16).reshape(-1, channels).T
            signal = signal.to(device=device, dtype=torch.float32) / 32768
            if channels == 1:
                signal = signal.expand(2, -1)
            signal = torch.nn.functional.pad(signal, (0, max(0, SAMPLE_RATE - valid)))
            if bool(signal.any()):
                vocals = model(forward(signal).unsqueeze(0))[0, SOURCES.index("vocals")]
                vocals = backward(vocals)[..., :valid]
                if not bool(torch.isfinite(vocals).all()) or vocals.shape != (2, valid):
                    raise RuntimeError("Demucs 출력이 유효하지 않거나 원본 길이와 다릅니다.")
            else:
                vocals = signal[..., :valid].clone()
            if channels == 1:
                vocals = vocals.mean(dim=0, keepdim=True)
            _checkpoint(cancelled)
            if vocals_tail is not None:
                vocals[..., :OVERLAP_FRAMES] = vocals_tail * (1 - fade) + vocals[..., :OVERLAP_FRAMES] * fade
            emitted = valid if offset + valid == frames else step
            samples = (vocals[..., :emitted].T * 32768).round().clamp(-32768, 32767)
            writer.write(samples.to(device="cpu", dtype=torch.int16).contiguous().numpy().astype("<i2", copy=False).tobytes())
            offset += emitted
            if offset < frames:
                pcm_tail = pcm[-OVERLAP_FRAMES * frame_bytes:]
                vocals_tail = vocals[..., step:]
            progress("Demucs 보컬 강화", min(0.99, offset / frames))


def enhance_vocals(source: Path, destination: Path, *, device: str = "cpu", cancelled, progress) -> dict:
    _checkpoint(cancelled)
    if device not in {"cpu", "cuda"}:
        raise ValueError("Demucs requires a CPU or CUDA device.")
    if source.resolve() == destination.resolve() or (destination.exists() and source.samefile(destination)):
        raise ValueError("Demucs processing must preserve the original source file.")
    info, data_offset = _pcm_wav_layout(source)
    progress("Demucs 모델 불러오는 중", 0.0)
    torch, torchaudio, model = _load_model(device)
    _checkpoint(cancelled)
    destination.parent.mkdir(parents=True, exist_ok=True)
    try:
        with tempfile.TemporaryDirectory(prefix="demucs-output-", dir=destination.parent) as directory:
            staged = Path(directory) / "vocal.wav"
            with source.open("rb") as reader, staged.open("wb") as writer:
                reader.seek(data_offset)
                writer.write(_wav_header(info))
                _separate_stream(reader, writer, info, torch, torchaudio, model, device, cancelled, progress)
            if _pcm_wav_info(staged) != info:
                raise RuntimeError("Demucs 출력의 샘플 수가 원본과 일치하지 않습니다.")
            _checkpoint(cancelled)
            os.replace(staged, destination)
    finally:
        del model
        if device == "cuda":
            torch.cuda.empty_cache()
    progress("Demucs 보컬 강화 완료", 1.0)
    return {**info, "engine": "demucs", "model": MODEL_ID, "device": device, "warnings": []}
