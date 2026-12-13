"""Local word suggestions for one bounded selection on the source clock."""
from __future__ import annotations

import math
from pathlib import Path

from . import cohere_local
from .inference import _checkpoint
from .overlap_recovery import _finite, _resolve_local_whisper, _transcribe_candidate
from .word_audio import SAMPLE_RATE, extract_selection

INVALID_WORDS = "선택 구간에 맞는 단어 시간을 얻지 못했습니다. 범위를 조정해 다시 시도하세요."
MODEL_MISSING = "선택한 로컬 모델이 없습니다. 모델 준비를 마친 뒤 다시 시도하세요."


def validate_interval(start, end):
    if (_finite(start) is None or _finite(end) is None or start < 0
            or not .1 - 1e-9 <= end - start <= 30 + 1e-9):
        raise ValueError("재전사할 단어를 0.1~30초 범위로 선택하세요.")


def available_models() -> list[str]:
    """Cache lookups only. Model preparation belongs to a separate explicit operation."""
    models = []
    for name in ("small", "base", "tiny", "medium", "large-v3-turbo", "large-v3"):
        try:
            _resolve_local_whisper(name)
        except (ImportError, RuntimeError, OSError, ValueError):
            continue
        models.append(f"whisper-{name}")
    _, prepared, _ = cohere_local.status()
    models.extend(f"cohere-{name}" for name, ready in prepared.items() if ready)
    return models


def _source_words(records, offset: float, limit: float) -> list[dict]:
    words = []
    previous = offset
    for record in records:
        if not record.get("words") and record.get("text", "").strip():
            raise ValueError(INVALID_WORDS)
        for word in record.get("words") or []:
            start, end = _finite(word.get("start")), _finite(word.get("end"))
            text = word.get("text")
            if (start is None or end is None or not isinstance(text, str)
                    or not text.strip() or len(text) > 1000 or len(words) >= 512):
                raise ValueError(INVALID_WORDS)
            # Intersect the actual model interval with the extracted samples.
            # Never invent times for untimed segments or reorder overlaps.
            left, right = max(offset, offset + start), min(limit, offset + end)
            if left < previous or right <= left:
                raise ValueError(INVALID_WORDS)
            item = {"start": left, "end": right, "text": text}
            probability = _finite(word.get("probability"))
            if probability is not None and 0 <= probability <= 1:
                item["probability"] = probability
            words.append(item)
            previous = right
    if not any(char.isalnum() for item in words for char in item["text"]):
        raise ValueError("선택 구간에서 음성을 찾지 못했습니다. 주변 단어도 함께 선택해 보세요.")
    return words


def retranscribe(media_path: Path, *, audio_track: int, start: float, end: float, engine: str,
                 whisper_model: str, cohere_model: str, language: str, vocabulary: list[str],
                 output_dir: Path, progress, cancelled) -> dict:
    validate_interval(start, end)
    _checkpoint(cancelled)
    if engine == "whisper":
        try:
            model_path = _resolve_local_whisper(whisper_model)
        except (ImportError, RuntimeError, OSError, ValueError):
            raise RuntimeError(MODEL_MISSING) from None
        model = f"whisper-{whisper_model}"
    elif engine == "cohere":
        cohere_local.require_model(cohere_model)
        model = f"cohere-{cohere_model}"
    else:
        raise ValueError("지원하지 않는 로컬 음성 인식 엔진입니다.")

    original = output_dir / "original.wav"
    first, last = math.ceil(start * SAMPLE_RATE), math.floor(end * SAMPLE_RATE)
    progress("선택한 원본 구간을 추출하는 중", .05)
    extract_selection(media_path, audio_track, first, last - first, original, cancelled)
    _checkpoint(cancelled)

    def report(_stage, fraction):
        progress("선택한 구간을 재전사하는 중", .15 + .8 * fraction)

    report("", 0)
    if engine == "cohere":
        records = cohere_local.transcribe(original, model=cohere_model, language=language, device="cpu",
                                          progress=report, cancelled=cancelled)
        warnings = []
    else:
        records, warnings = _transcribe_candidate(original, model_path=model_path, language=language, vocabulary=vocabulary,
                                                   duration=(last - first) / SAMPLE_RATE, progress=report, cancelled=cancelled)
        # The reused gate reports positions relative to a clip. Avoid displaying
        # those as source times or suggesting that an edit was already applied.
        if warnings:
            warnings = ["인식이 불확실한 부분이 있습니다. 원음을 듣고 누락된 단어가 있는지 확인하세요."]
    _checkpoint(cancelled)
    words = _source_words(records, max(start, first / SAMPLE_RATE), min(end, last / SAMPLE_RATE))
    return {"start": start, "end": end, "model": model, "language": language, "words": words,
            "originalFile": original.name, "warnings": warnings}
