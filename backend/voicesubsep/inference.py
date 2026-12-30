"""Local, sequential ASR and optional diarization. No model is imported at startup.

Nemotron's native Transformers API is documented at
https://huggingface.co/nvidia/Nemotron-3-Diarization (2026-09-24).
The processor, not the internal 80 ms encoder stride, determines output timing.
"""

from __future__ import annotations

import gc
import importlib
import json
import math
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from typing import Any, Callable
import wave

from .model_cache import resolve_nemotron_model, resolve_whisper_model
from .asr_windows import speaker_change_clips
from .recognition_preview import RecognitionPreview
from .speech_activity import SpeechActivityCancelled, SpeechActivityGate
from .speaker_evidence import attach_speaker_evidence


class AnalysisCancelled(Exception):
    """The worker observed a cancellation request at a safe boundary."""


NEMOTRON_MODEL = "nvidia/Nemotron-3-Diarization"
WHISPER_MODELS = {"tiny", "base", "small", "medium", "large-v3", "large-v3-turbo", "turbo"}
COLORS = ["#2563eb", "#db2777", "#059669", "#d97706", "#7c3aed", "#0891b2", "#dc2626", "#64748b"]
Progress = Callable[[str, float], None]
Cancelled = Callable[[], bool]


def _whisper_class():
    try:
        return importlib.import_module("faster_whisper").WhisperModel
    except Exception as exc:
        raise RuntimeError(
            "Whisper 실행 모듈을 불러올 수 없습니다. 이 서버의 Python 환경에 "
            "faster-whisper를 설치하고 서버를 다시 시작하세요. docs/MODEL-SETUP.md를 확인하세요."
        ) from exc


def _nemotron_classes():
    try:
        torch = importlib.import_module("torch")
        transformers = importlib.import_module("transformers")
        model = getattr(transformers, "Nemotron3DiarizationForAudioFrameClassification")
        processor = getattr(transformers, "Nemotron3DiarizationProcessor")
        # The processor delegates to this extractor. Model/processor imports
        # alone can succeed while its required audio dependencies are absent.
        extractor = getattr(transformers, "NemotronAsrStreamingFeatureExtractor")
        importlib.import_module("librosa")
        extractor()
        if not callable(getattr(processor, "extract_speaker_dict", None)):
            raise ImportError("Native Nemotron postprocessor is unavailable")
        return torch, model, processor
    except Exception as exc:
        raise RuntimeError(
            "Nemotron 화자 구분 실행환경을 준비해야 합니다. 지원 PyTorch·Transformers·librosa가 "
            "필요합니다. docs/MODEL-SETUP.md의 화자 구분 설치 절차를 확인하세요. "
            f"원인: {type(exc).__name__}: {str(exc)[:300]}"
        ) from exc


def capabilities() -> dict[str, bool]:
    """Import availability only: does not download or check cached model weights."""
    return capability_report()["engines"]


def _qwen_classes():
    try:
        from .qwen_asr import load_qwen_classes
        return load_qwen_classes()
    except Exception as exc:
        raise RuntimeError("Qwen 음성 인식·시간 정렬 실행환경을 준비해야 합니다. 지원 Transformers와 soynlp·nagisa가 필요합니다.") from exc


def capability_report() -> dict:
    """Report actionable dependency errors without loading model weights."""
    result = {"whisper": False, "nemotron": False, "qwen": False}
    issues = {"whisper": None, "nemotron": None, "qwen": None}
    for name, loader in (("whisper", _whisper_class), ("nemotron", _nemotron_classes), ("qwen", _qwen_classes)):
        try:
            loader()
            result[name] = True
        except RuntimeError as exc:
            issues[name] = str(exc)
    return {"engines": result, "engineIssues": issues}


def _checkpoint(cancelled: Cancelled) -> None:
    if cancelled():
        raise AnalysisCancelled("분석 취소 요청을 처리했습니다.")


def _run(args: list[str], cancelled: Cancelled) -> str:
    """Poll subprocesses without a shell; cancellation always reaps the child."""
    _checkpoint(cancelled)
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    process = subprocess.Popen(
        args, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, encoding="utf-8", errors="replace", creationflags=flags,
    )
    try:
        while True:
            _checkpoint(cancelled)
            try:
                stdout, stderr = process.communicate(timeout=0.2)
                break
            except subprocess.TimeoutExpired:
                continue
        if process.returncode:
            # Tool output is bounded; paths never originate in a user shell command.
            raise RuntimeError(f"{Path(args[0]).stem} 처리 실패: {stderr[-1600:].strip()}")
        return stdout
    finally:
        if process.poll() is None:
            process.kill()
            process.communicate()


def _number(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) else None


def _extract_audio(media_path: Path, audio_track: int, destination: Path, cancelled: Cancelled) -> tuple[float, int]:
    ffmpeg, ffprobe = shutil.which("ffmpeg"), shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        raise RuntimeError("FFmpeg와 ffprobe가 필요합니다. 설치 후 PATH를 확인하고 서버를 다시 시작하세요.")
    metadata = json.loads(_run([
        ffprobe, "-v", "error", "-protocol_whitelist", "file,pipe", "-show_streams", "-show_format", "-of", "json", str(media_path),
    ], cancelled))
    selected = next((stream for stream in metadata.get("streams", []) if
                     stream.get("index") == audio_track and stream.get("codec_type") == "audio"), None)
    if selected is None:
        raise RuntimeError("선택한 오디오 트랙이 없습니다. 미디어를 다시 열고 트랙을 선택하세요.")
    # Preserve the source player's zero-based timeline, including a delayed audio
    # track and timestamp gaps. Only this global stream index is downmixed. Never
    # combine separate tracks. The original file is left untouched.
    _run([
        ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
        "-copyts", "-start_at_zero", "-protocol_whitelist", "file,pipe", "-i", str(media_path),
        "-map", f"0:{audio_track}", "-vn", "-sn", "-dn",
        "-af", "aresample=16000:async=1:first_pts=0", "-ac", "1", "-ar", "16000",
        "-c:a", "pcm_s16le", str(destination),
    ], cancelled)
    with wave.open(str(destination), "rb") as wav:
        audio_duration = wav.getnframes() / wav.getframerate()
    if audio_duration <= 0:
        raise RuntimeError("선택한 오디오 트랙에 분석할 샘플이 없습니다.")
    media_duration = _number(metadata.get("format", {}).get("duration")) or 0.0
    return max(audio_duration, media_duration), int(selected.get("channels") or 1)


def prepare_preprocessing_audio(media_path: Path, audio_track: int, destination: Path,
                                cancelled: Cancelled = lambda: False) -> tuple[float, int]:
    """Decode one source track for VST effects, preserving the player's time origin.

    VST effects receive stereo 48 kHz PCM16 before the speech-model downsample.
    RF64 permits recordings longer than the ordinary WAV 4 GiB boundary. The
    original track and its silence/delayed start are never trimmed or replaced.
    """
    ffmpeg, ffprobe = shutil.which("ffmpeg"), shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        raise RuntimeError("FFmpeg와 ffprobe가 필요합니다. 설치 후 PATH를 확인하세요.")
    metadata = json.loads(_run([
        ffprobe, "-v", "error", "-protocol_whitelist", "file,pipe", "-show_streams", "-show_format", "-of", "json", str(media_path),
    ], cancelled))
    selected = next((stream for stream in metadata.get("streams", []) if
                     stream.get("index") == audio_track and stream.get("codec_type") == "audio"), None)
    if selected is None:
        raise RuntimeError("선택한 오디오 트랙이 없습니다. 미디어를 다시 열고 트랙을 선택하세요.")
    _run([
        ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-threads", "2",
        "-copyts", "-start_at_zero", "-protocol_whitelist", "file,pipe", "-i", str(media_path),
        "-map", f"0:{audio_track}", "-vn", "-sn", "-dn", "-filter_threads", "1",
        "-af", "aresample=48000:async=1:first_pts=0", "-ac", "2", "-ar", "48000",
        "-c:a", "pcm_s16le", "-rf64", "auto", str(destination),
    ], cancelled)
    prepared = json.loads(_run([
        ffprobe, "-v", "error", "-protocol_whitelist", "file,pipe", "-show_format", "-of", "json", str(destination),
    ], cancelled))
    audio_duration = _number(prepared.get("format", {}).get("duration")) or 0.0
    if audio_duration <= 0:
        raise RuntimeError("선택한 오디오 트랙에 처리할 샘플이 없습니다.")
    media_duration = _number(metadata.get("format", {}).get("duration")) or 0.0
    return max(audio_duration, media_duration), int(selected.get("channels") or 1)


def resample_preprocessing_audio(source: Path, destination: Path,
                                 cancelled: Cancelled = lambda: False) -> None:
    """Downsample the host's time-aligned output without adding/removing gaps."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("FFmpeg가 필요합니다. 설치 후 PATH를 확인하세요.")
    _run([
        ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-threads", "2",
        "-protocol_whitelist", "file,pipe", "-i", str(source), "-map", "0:a:0", "-vn", "-sn", "-dn",
        "-filter_threads", "1", "-af", "aresample=16000", "-ac", "1", "-ar", "16000",
        "-c:a", "pcm_s16le", str(destination),
    ], cancelled)
    with wave.open(str(destination), "rb") as wav:
        if wav.getnframes() <= 0 or wav.getframerate() != 16000 or wav.getnchannels() != 1 or wav.getsampwidth() != 2:
            raise RuntimeError("VST 처리 음성을 분석용 16 kHz 모노로 변환하지 못했습니다.")


def _release_memory() -> None:
    gc.collect()
    torch = sys.modules.get("torch")
    if torch is not None:
        try:
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass


def _transcribe(path: Path, *, model_name: str, language: str, device: str,
                duration: float, progress: Progress, cancelled: Cancelled,
                clip_timestamps: list[float] | None = None,
                recognition_preview: RecognitionPreview | None = None,
                silence_warnings: list[str] | None = None,
                vocabulary: list[str] | None = None) -> list[dict]:
    _checkpoint(cancelled)
    from .vocabulary import validate_vocabulary
    terms = validate_vocabulary([] if vocabulary is None else vocabulary)
    if device == "cuda":
        from .gpu_runtime import ensure_cuda_runtime

        progress("CUDA 실행 환경 확인", 0.10)
        ensure_cuda_runtime()
    model_class = _whisper_class()
    model_name = "large-v3-turbo" if model_name == "turbo" else model_name
    model = None
    segments = None
    speech_activity = None
    records: list[dict] = []
    try:
        progress("Whisper 모델 준비 (첫 실행 시 가중치 다운로드)", 0.12)
        model_path = resolve_whisper_model(model_name)
        _checkpoint(cancelled)
        model = model_class(model_path, device=device, compute_type="int8" if device == "cpu" else "float16")
        _checkpoint(cancelled)
        if terms:
            # faster-whisper truncates hotwords inside get_prompt. Check its
            # exact tokenizer/window first so a saved term is never silently lost.
            hint_tokens = model.hf_tokenizer.encode(" " + ", ".join(terms), add_special_tokens=False).ids
            hint_limit = model.max_length // 2 - 1
            if len(hint_tokens) > hint_limit:
                raise ValueError(f"Whisper 용어 힌트는 이 모델에서 {hint_limit}토큰까지 지원합니다. "
                                 "용어를 줄이거나 Qwen을 선택하세요. 용어를 자동으로 자르지 않습니다.")
        progress("대사 전사", 0.17)
        segments, _ = model.transcribe(
            str(path), language=None if language == "auto" else language,
            # AUTO means the recording's main language. Per-segment detection
            # can switch languages on short/noisy speech; use Whisper's initial
            # detection once, without filtering text by its written language.
            task="transcribe", multilingual=False,
            # Explicit diarizer-guided clips disable faster-whisper's own VAD.
            # Use an independent conservative gate below, retaining source
            # timestamps and all uncertain voice/noise boundaries.
            word_timestamps=True, vad_filter=False, condition_on_previous_text=False,
            beam_size=5,
            **({"hotwords": ", ".join(terms)} if terms else {}),
            **({"clip_timestamps": clip_timestamps} if clip_timestamps else {}),
        )
        speech_activity = SpeechActivityGate(path, cancelled)
        last_progress = 0.17
        for segment in segments:
            _checkpoint(cancelled)
            words = []
            dropped = False
            for word in segment.words or []:
                verdict = speech_activity.classify(word.start, word.end, getattr(word, "probability", None))
                if verdict == "silence":
                    dropped = True
                    continue
                item = {"start": word.start, "end": word.end, "text": word.word}
                if verdict == "uncertain":
                    item["_speechUncertain"] = True
                probability = _number(getattr(word, "probability", None))
                if probability is not None:
                    item["probability"] = min(1.0, max(0.0, probability))
                words.append(item)
            # Never fall back to the original segment text when all its words
            # were rejected, or publish that text in interim recognition.
            keep = bool(words) if segment.words else speech_activity.classify(segment.start, segment.end) != "silence"
            if keep:
                text = "".join(word["text"] for word in words) if dropped else segment.text
                records.append({"start": segment.start, "end": segment.end, "text": text, "words": words})
                if recognition_preview is not None:
                    recognition_preview(text)
            last_progress = max(last_progress, min(0.64, 0.17 + 0.47 * max(0.0, segment.end) / duration))
            progress("대사 전사", last_progress)
        _checkpoint(cancelled)
        return records
    except AnalysisCancelled:
        raise
    except SpeechActivityCancelled:
        raise AnalysisCancelled("분석 취소 요청을 처리했습니다.") from None
    except Exception as exc:
        raise RuntimeError(
            "Whisper 실행에 실패했습니다. 선택한 장치의 실행 환경과 모델 다운로드 연결을 확인하세요. "
            "CUDA 오류라면 CPU 또는 더 작은 모델로 다시 실행할 수 있습니다. " + str(exc)[:500]
        ) from exc
    finally:
        if speech_activity is not None:
            if silence_warnings is not None:
                silence_warnings.extend(speech_activity.warnings())
            speech_activity.close()
        if segments is not None and callable(getattr(segments, "close", None)):
            segments.close()
        if model is not None:
            unload = getattr(getattr(model, "model", None), "unload_model", None)
            if callable(unload):
                try:
                    unload()
                except Exception:
                    pass
        segments = None
        model = None
        _release_memory()


def _stream_chunks(audio, processor):
    """Follow the native processor's lookahead/window contract; retain global IDs."""
    first_size = processor.num_samples_first_audio_chunk
    if len(audio) <= first_size:
        yield audio, True, True, len(audio)
        return
    yield audio[:first_size], True, False, first_size
    cursor = processor.num_mel_frames_per_step
    start = processor.audio_chunk_start(cursor)
    while start + processor.num_samples_per_audio_chunk < len(audio):
        end = start + processor.num_samples_per_audio_chunk
        yield audio[start:end], False, False, end
        cursor += processor.num_mel_frames_per_step
        start = processor.audio_chunk_start(cursor)
    yield audio[start:], False, True, len(audio)


def _configure_file_diarization(processor, model) -> None:
    """Use the official offline context with bounded, cancellable forwards.

    Uploads already contain future audio. The one-second live preset can merge
    similar voices before it has enough context. Keep the processor's alignment
    and a single cache, but match BOTH offline chunk and FIFO/update sizes.
    """
    config = model.config
    processor.streaming_modes = {
        **processor.streaming_modes,
        "file": (config.chunk_length, config.chunk_right_context),
    }
    processor.set_streaming_mode("file")
    config.streaming_config.fifo_length = config.fifo_length
    config.streaming_config.speaker_cache_update_period = config.speaker_cache_update_period


def _diarize(path: Path, *, device: str, progress: Progress, cancelled: Cancelled) -> list[dict]:
    torch, model_class, processor_class = _nemotron_classes()
    if device == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("PyTorch에서 CUDA 장치를 찾지 못했습니다. CUDA용 PyTorch를 설치하거나 CPU를 선택하세요.")
    model = processor = inputs = outputs = cache = logits = audio = None
    chunks: list = []
    try:
        _checkpoint(cancelled)
        progress("Nemotron 모델 준비 (첫 실행 시 가중치 다운로드)", 0.67)
        model_path = resolve_nemotron_model()
        _checkpoint(cancelled)
        processor = processor_class.from_pretrained(model_path, local_files_only=True)
        model = model_class.from_pretrained(model_path, local_files_only=True).to(device).eval()
        # Float32 avoids assuming BF16 support on arbitrary user-selected GPUs.
        _configure_file_diarization(processor, model)
        sampling_rate = processor.feature_extractor.sampling_rate
        if sampling_rate != 16000:
            raise RuntimeError("Nemotron 모델의 샘플률이 예상한 16 kHz와 다릅니다.")
        np = importlib.import_module("numpy")
        with wave.open(str(path), "rb") as wav:
            if wav.getnchannels() != 1 or wav.getsampwidth() != 2 or wav.getframerate() != sampling_rate:
                raise RuntimeError("분석용 오디오 형식이 16 kHz mono PCM16이 아닙니다.")
            audio = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768.0
        with torch.inference_mode():
            for samples, first, last, consumed in _stream_chunks(audio, processor):
                _checkpoint(cancelled)
                inputs = processor(samples, sampling_rate=sampling_rate, is_streaming=True,
                                   is_first_audio_chunk=first, is_last_audio_chunk=last)
                inputs = inputs.to(model.device, dtype=model.dtype)
                outputs = model(**inputs, speaker_cache=cache)
                cache = outputs.speaker_cache
                chunks.append(outputs.logits.detach().cpu())
                progress("화자 활동 분석", 0.70 + 0.24 * consumed / len(audio))
        _checkpoint(cancelled)
        logits = torch.cat(chunks, dim=1)
        # Official extraction applies sigmoid + threshold and uses the 10 ms mel
        # frame stride; overlapping speakers intentionally produce overlap.
        return processor.extract_speaker_dict(logits)[0]
    except AnalysisCancelled:
        raise
    except Exception as exc:
        raise RuntimeError(
            "Nemotron 화자 분석에 실패했습니다. 지원 실행환경, 장치 메모리와 "
            "모델 캐시를 확인한 뒤 다시 실행하세요. " + str(exc)[:500]
        ) from exc
    finally:
        model = processor = inputs = outputs = cache = logits = audio = None
        chunks.clear()
        _release_memory()


def _clean_span(start: Any, end: Any, duration: float) -> tuple[float, float, bool] | None:
    start_value, end_value = _number(start), _number(end)
    if start_value is None or end_value is None:
        return None
    clipped_start, clipped_end = max(0.0, min(duration, start_value)), max(0.0, min(duration, end_value))
    if clipped_end <= clipped_start:
        return None
    return clipped_start, clipped_end, clipped_start != start_value or clipped_end != end_value


def merge_speaker_intervals(segments: list[dict], duration: float) -> list[dict]:
    """Union duplicate/touching same-speaker intervals without merging people."""
    per_speaker: dict[str, list[tuple[float, float]]] = {}
    for segment in segments:
        # Native Transformers fields are capitalized, unlike our normalized data.
        start = segment.get("Start", segment.get("start"))
        end = segment.get("End", segment.get("end"))
        speaker = segment.get("Speaker", segment.get("speaker"))
        if speaker is None:
            continue
        span = _clean_span(start, end, duration)
        if span is not None:
            per_speaker.setdefault(str(speaker), []).append(span[:2])
    merged = []
    for speaker, spans in per_speaker.items():
        for start, end in sorted(spans):
            if merged and merged[-1]["speaker"] == speaker and start <= merged[-1]["end"] + 1e-9:
                merged[-1]["end"] = max(merged[-1]["end"], end)
            else:
                merged.append({"start": start, "end": end, "speaker": speaker})
    return sorted(merged, key=lambda item: (item["start"], item["end"], item["speaker"]))


def _attribute(start: float, end: float, intervals: list[dict]) -> tuple[str | None, list[str]]:
    relevant = [item for item in intervals if item["end"] > start and item["start"] < end]
    coverage: dict[str, float] = {}
    for item in relevant:
        coverage[item["speaker"]] = coverage.get(item["speaker"], 0) + min(end, item["end"]) - max(start, item["start"])
    # A midpoint label can silently give a second person's words to the first.
    # Any actual simultaneous activity intersecting this word stays unassigned.
    for i, left in enumerate(relevant):
        for right in relevant[i + 1:]:
            if left["speaker"] != right["speaker"] and min(end, left["end"], right["end"]) > max(start, left["start"], right["start"]) + 1e-6:
                return None, ["overlap", "unassigned"]
    ranked = sorted(coverage.items(), key=lambda item: item[1], reverse=True)
    width = end - start
    if ranked and ranked[0][1] / width >= 0.6 and (len(ranked) == 1 or ranked[1][1] / width < 0.2):
        return ranked[0][0], []
    return None, ["unassigned"] + (["timing"] if len(ranked) > 1 else [])


def _validate_speaker_boundary_ms(value: int) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 800:
        raise RuntimeError("화자 경계 보정은 0~800ms 사이의 정수여야 합니다.")


def _compensate_speaker_boundaries(atoms: list[tuple[dict, str | None, list[str]]],
                                  intervals: list[dict], tolerance_ms: int) -> int:
    """Repair short boundary words using only immediate, strictly assigned anchors.

    Keep original words/timestamps and detected activity intact. The snapshot
    prevents a repaired word becoming evidence for further repairs. Words with
    no actual activity intersection are never attributed by proximity alone.
    """
    if not tolerance_ms:
        return 0
    strict_atoms = list(atoms)
    repaired = 0
    epsilon = 1e-6
    for index, (word, identity, reasons) in enumerate(strict_atoms):
        if identity is not None or "unassigned" not in reasons or any(
            reason in reasons for reason in ("overlap", "timing")
        ):
            continue
        start, end = word["start"], word["end"]
        width = end - start
        if width <= 0 or width > 0.8 + epsilon:
            continue
        relevant = [item for item in intervals if item["end"] > start and item["start"] < end]
        candidates = {item["speaker"] for item in relevant}
        if len(candidates) != 1:
            continue
        candidate = next(iter(candidates))
        covered = sum(min(end, item["end"]) - max(start, item["start"]) for item in relevant)
        if width - covered > tolerance_ms / 1000 + epsilon:
            continue
        anchors = []
        conflict = False
        for neighbor_index in (index - 1, index + 1):
            if not 0 <= neighbor_index < len(strict_atoms):
                continue
            neighbor, neighbor_identity, neighbor_reasons = strict_atoms[neighbor_index]
            gap = start - neighbor["end"] if neighbor_index < index else neighbor["start"] - end
            if gap < -epsilon:
                conflict = True  # Intersecting ASR words have uncertain timing.
                break
            if gap > 0.2 + epsilon or neighbor_identity is None:
                continue
            if neighbor_identity != candidate:
                conflict = True
                break
            if any(reason in neighbor_reasons for reason in ("overlap", "timing", "unassigned")):
                continue
            bridge_start, bridge_end = min(start, neighbor["start"]), max(end, neighbor["end"])
            if any(item["speaker"] != candidate and item["end"] > bridge_start
                   and item["start"] < bridge_end for item in intervals):
                continue
            anchors.append(neighbor_index)
        if anchors and not conflict:
            atoms[index] = (word, candidate, ["speaker_boundary" if reason == "unassigned" else reason
                                             for reason in reasons])
            repaired += 1
    return repaired


def _overlap_review(intervals: list[dict], speaker_ids: dict[str, str], cancelled: Cancelled):
    """Sweep the unioned per-speaker intervals, independent of ASR coverage.

    Preserve changes of active speakers and divide long spans evenly, leaving
    room for surrounding audio in a 20 second recovery request. The limit only
    affects optional review metadata, never the transcript or word times.
    """
    events: dict[float, list[tuple[str, bool]]] = {}
    for interval in intervals:
        speaker_id = speaker_ids[interval["speaker"]]
        events.setdefault(interval["start"], []).append((speaker_id, True))
        events.setdefault(interval["end"], []).append((speaker_id, False))
    active: set[str] = set()
    ranges: list[dict] = []
    previous, omitted = 0., 0
    previous_solo = awaiting = None
    for index, (at, changes) in enumerate(sorted(events.items())):
        if index % 1024 == 0:
            _checkpoint(cancelled)
        # A time-order hint needs two independent solo shoulders. Do not
        # infer who the second person is from one voice or a change of label.
        solo = next(iter(active)) if len(active) == 1 and at - previous >= .6 - 1e-9 else None
        if awaiting is not None:
            span, before = awaiting
            if solo and solo != before and solo in span["speakerIds"]:
                span["edgeSpeakers"] = [before, solo]
            awaiting = None
        if len(active) >= 2 and at > previous:
            parts = math.ceil((at - previous) / 18)
            keep = min(parts, 5000 - len(ranges))
            omitted += parts - keep
            if keep:
                ids = sorted(active)
                left = previous
                for i in range(1, keep + 1):
                    right = at if i == parts else previous + (at - previous) * i / parts
                    ranges.append({"start": left, "end": right, "speakerIds": ids})
                    left = right
                if (len(active) == 2 and parts == 1 and at - previous >= .5
                        and previous_solo in active):
                    awaiting = (ranges[-1], previous_solo)
        previous_solo = solo
        for speaker_id, entering in changes:
            if entering:
                active.add(speaker_id)
            else:
                active.discard(speaker_id)
        previous = at
    return ranges, omitted


def build_result(records: list[dict], diarization_segments: list[dict] | None, *, duration: float,
                 speaker_count: int, mode: str, speaker_boundary_ms: int = 500,
                 diarization_provider: str = "nemotron", audio_track: int = 0,
                 cancelled: Cancelled = lambda: False) -> dict:
    """Pure attribution/segmentation; source times and silent gaps are preserved."""
    _validate_speaker_boundary_ms(speaker_boundary_ms)
    if not math.isfinite(duration) or duration <= 0:
        raise RuntimeError("미디어 길이를 확인할 수 없습니다.")
    intervals = merge_speaker_intervals(diarization_segments or [], duration)
    identities = list(dict.fromkeys(item["speaker"] for item in intervals))
    speaker_ids = {identity: f"speaker-{i + 1}" for i, identity in enumerate(identities)}
    speakers = [{"id": speaker_ids[identity], "name": f"인물 {i + 1}", "color": COLORS[i % len(COLORS)]}
                for i, identity in enumerate(identities)]
    warnings = []
    # The UI's fourth option means "4 or more"; it is not a detection cap.
    mismatch = diarization_segments is not None and (
        len(speakers) < 4 if speaker_count == 4 else len(speakers) != speaker_count
    )
    if mismatch:
        expected = "4명 이상" if speaker_count == 4 else f"{speaker_count}명"
        warnings.append(f"설정 인원 {expected}과 검출 화자 {len(speakers)}명이 다릅니다. 검출 화자를 강제로 합치지 않았습니다.")
    if diarization_provider == "nemotron" and len(speakers) >= 8:
        warnings.append("Nemotron의 최대 8개 화자 채널이 모두 사용됐습니다. 추가 화자가 섞였는지 확인하세요.")
    if diarization_segments is None:
        warnings.append("전사만 실행했습니다. 인물은 자동 추정하지 않았으므로 직접 배정하세요.")
    if mode == "overlap":
        warnings.append("겹침 모드는 화자 활동의 겹침을 검수 표시합니다. 음성 분리나 누락된 두 번째 대사의 복원은 수행하지 않습니다.")
        if diarization_segments is None:
            warnings.append("화자 구분을 끈 상태이므로 겹침 구간도 자동 검출하지 않았습니다.")
    captions: list[dict] = []
    invalid = 0
    boundary_repairs = 0
    word_sources: dict[int, dict] = {}
    for record_index, record in enumerate(sorted(records, key=lambda item: _number(item.get("start")) or 0)):
        _checkpoint(cancelled)
        source_words = record.get("words") or []
        fallback = not source_words
        if fallback:
            source_words = [{"start": record.get("start"), "end": record.get("end"), "text": record.get("text", "")}]
        atoms = []
        for word in source_words:
            span = _clean_span(word.get("start"), word.get("end"), duration)
            text = str(word.get("text", ""))
            if span is None or not text.strip():
                invalid += 1
                continue
            start, end, clipped = span
            identity, reasons = _attribute(start, end, intervals)
            if word.get("_speechUncertain") is True:
                reasons.append("speech_uncertain")
            if fallback or clipped:
                reasons = list(dict.fromkeys([*reasons, "timing"]))
            if mismatch:
                reasons.append("speaker_count")
            clean_word = {"start": round(start, 6), "end": round(end, 6), "text": text}
            probability = _number(word.get("probability"))
            if probability is not None:
                clean_word["probability"] = max(0, min(1, probability))
            word_sources[id(clean_word)] = {"identity": identity, "reasons": list(reasons), "record": record_index,
                                           "probability": word.get("probability")}
            atoms.append((clean_word, identity, reasons))
        atoms.sort(key=lambda item: (item[0]["start"], item[0]["end"]))
        boundary_repairs += _compensate_speaker_boundaries(atoms, intervals, speaker_boundary_ms)
        group: dict | None = None
        for word, identity, reasons in atoms:
            speaker_id = speaker_ids.get(identity)
            # Keep speaker changes, review boundaries and long silent gaps intact.
            can_append = group is not None and group["speakerId"] == speaker_id and group["reasons"] == reasons
            can_append = can_append and word["start"] - group["end"] <= 0.7 and word["end"] - group["start"] <= 6.0
            can_append = can_append and len(group["text"] + word["text"]) <= 70
            if can_append:
                if word["start"] < group["end"] - 0.001 and "timing" not in group["reasons"]:
                    group["reasons"].append("timing")
                group["words"].append(word)
                group["end"] = max(group["end"], word["end"])
                group["text"] += word["text"]
            else:
                group = {"id": "", "start": word["start"], "end": word["end"], "text": word["text"],
                         "speakerId": speaker_id, "reasons": list(reasons), "reviewed": False, "words": [word]}
                captions.append(group)
    captions.sort(key=lambda item: (item["start"], item["end"]))
    for i, caption in enumerate(captions):
        caption["id"] = f"caption-{i + 1}"
        caption["text"] = caption["text"].strip()
    reduced_evidence = attach_speaker_evidence(captions, word_sources, intervals, speaker_ids,
                                             diarization=diarization_segments is not None,
                                             tolerance_ms=speaker_boundary_ms,
                                             checkpoint=lambda: _checkpoint(cancelled))
    if reduced_evidence:
        warnings.append(f"근거 용량 제한으로 자막 {reduced_evidence}개의 상세 근거를 줄였습니다. 원문·시간·인물은 보존했고 추천은 필요한 근거가 남은 항목에만 표시합니다.")
    if invalid:
        warnings.append(f"시간이 유효하지 않거나 비어 있는 단어 {invalid}개를 자막으로 만들지 못했습니다. 해당 원문 구간을 확인하세요.")
    if not captions:
        warnings.append("생성된 대사 자막이 없습니다. 무음 또는 전사 누락인지 원본을 확인하세요.")
    if boundary_repairs:
        warnings.append(f"화자 경계 보정 {speaker_boundary_ms}ms로 짧은 단어 {boundary_repairs}개를 인접 화자에 연결했습니다. 경계 보정 표시를 확인하세요.")
    if any("overlap" in caption["reasons"] for caption in captions):
        warnings.append("여러 화자가 동시에 활동한 단어는 인물 미지정으로 남겼습니다. 모든 겹친 대사가 복원됐다는 뜻은 아닙니다.")
    # Independently report detected overlap even when Whisper returned no words
    # there. A missing word cannot carry a low-confidence/review flag itself.
    windows, omitted = _overlap_review(intervals, speaker_ids, cancelled)
    if windows:
        preview = ", ".join(f"{w['start']:.2f}–{w['end']:.2f}초" for w in windows[:8])
        warnings.append(f"화자 활동 겹침 {len(windows)}구간을 검출했습니다: {preview}" + (" 외" if len(windows) > 8 else "") + ". 자막이 없는 부분도 원본에서 확인하세요.")
    if omitted:
        warnings.append(f"겹침 목록에 처음 5,000개를 저장했습니다. 추가 {omitted}개 구간은 원본에서 확인하세요.")
    _checkpoint(cancelled)
    result = {"captions": captions, "speakers": speakers, "duration": duration, "warnings": warnings}
    if windows:
        result["overlapReview"] = {"audioTrack": audio_track, "ranges": windows}
    return result


def analyze(media_path: Path, *, audio_track: int, mode: str, speaker_count: int,
            whisper_model: str, language: str, device: str, diarization: bool,
            progress: Progress, cancelled: Cancelled, speaker_boundary_ms: int = 500,
            preprocessing: dict | None = None,
            recognition_preview: RecognitionPreview | None = None,
            asr_provider: str = "local", provider_model: str | None = None,
            cloud_consent: bool = False, get_provider_key: Callable[[], str] | None = None,
            local_asr_engine: str = "whisper", qwen_model: str = "1.7b", cohere_model: str = "nano",
            diarization_provider: str = "nemotron", diarization_consent: bool = False,
            get_diarization_key: Callable[[], str] | None = None,
            vocabulary: list[str] | None = None) -> dict:
    _checkpoint(cancelled)
    from .vocabulary import validate_vocabulary, vocabulary_for_provider, UNSUPPORTED as VOCABULARY_UNSUPPORTED
    requested_terms = validate_vocabulary([] if vocabulary is None else vocabulary)
    is_local_cohere = asr_provider == "local" and local_asr_engine == "cohere"
    cohere_device = device
    terms = vocabulary_for_provider(requested_terms, "cohere" if is_local_cohere else asr_provider, provider_model)
    _validate_speaker_boundary_ms(speaker_boundary_ms)
    if mode not in {"standard", "overlap"} or device not in {"cpu", "cuda"}:
        raise RuntimeError("지원하지 않는 분석 모드 또는 장치입니다.")
    if whisper_model not in WHISPER_MODELS or isinstance(speaker_count, bool) or not 1 <= speaker_count <= 4:
        raise RuntimeError("지원하지 않는 Whisper 모델 또는 설정 인원입니다.")
    if local_asr_engine not in {"whisper", "qwen", "cohere"} or qwen_model not in {"0.6b", "1.7b"} or diarization_provider not in {"nemotron", "deepgram"}:
        raise RuntimeError("지원하지 않는 음성 인식 또는 화자 구분 엔진입니다.")
    if diarization and diarization_provider == "deepgram":
        if diarization_consent is not True or get_diarization_key is None:
            raise RuntimeError("Deepgram 화자 구분 전송 동의와 API 키가 필요합니다.")
        get_diarization_key()
    if asr_provider != "local":
        from .cloud_asr import validate_cloud_options

        validate_cloud_options(asr_provider, provider_model, cloud_consent)
        if get_provider_key is None:
            raise RuntimeError("클라우드 API 키를 먼저 등록하세요.")
        get_provider_key()  # Fail before extraction/model work if the session key was removed.
    elif provider_model is not None:
        raise RuntimeError("로컬 분석에는 클라우드 모델을 사용할 수 없습니다.")
    if isinstance(audio_track, bool) or not isinstance(audio_track, int) or audio_track < 0:
        raise RuntimeError("오디오 트랙 인덱스가 유효하지 않습니다.")
    if not media_path.is_file():
        raise RuntimeError("분석할 원본 미디어를 찾을 수 없습니다.")
    if preprocessing is not None and (not isinstance(preprocessing, dict)
            or preprocessing.get("applyTo", "asr") not in {"asr", "both"}
            or not isinstance(preprocessing.get("chain"), list)):
        raise RuntimeError("VST 사전처리 설정이 유효하지 않습니다.")
    chain = preprocessing["chain"] if preprocessing else []
    if any(not isinstance(item, dict) for item in chain):
        raise RuntimeError("VST 체인 항목이 유효하지 않습니다.")
    enabled_chain = [item for item in chain if item.get("enabled", True)]
    noise_reduction = preprocessing.get("noiseReduction") if preprocessing else None
    if noise_reduction is not None:
        from .noise_reduction import validate_noise_reduction
        noise_reduction = validate_noise_reduction(noise_reduction)
    vocal_enhancement = preprocessing.get("vocalEnhancement") if preprocessing else None
    if vocal_enhancement is not None:
        from .vocal_enhancement import require_model, validate_vocal_enhancement
        vocal_enhancement = validate_vocal_enhancement(vocal_enhancement)
        require_model()
    if asr_provider == "local":
        if local_asr_engine == "qwen":
            _qwen_classes()
            from .qwen_asr import alignment_language
            alignment_language(language, allow_auto=True)
        elif is_local_cohere:
            from .cloud_asr import COHERE_LANGUAGES
            from .cohere_local import effective_device, require_model
            if language not in COHERE_LANGUAGES:
                raise RuntimeError("Cohere Transcribe 2가 지원하는 언어 또는 자동 감지를 선택하세요.")
            require_model(cohere_model)
            cohere_device = effective_device(device)
        else:
            _whisper_class()
    if diarization and diarization_provider == "nemotron":
        _nemotron_classes()  # Fail before extraction/ASR if requested engine is missing.
    progress("선택한 오디오 트랙 확인", 0.02)
    with tempfile.TemporaryDirectory(prefix="voicesubsep-") as directory:
        wav_path = Path(directory) / "selected-track.wav"
        duration, channels = _extract_audio(media_path, audio_track, wav_path, cancelled)
        _checkpoint(cancelled)
        progress("선택한 트랙을 분석용 16 kHz 음성으로 준비", 0.10)
        def mapped_progress(low, high, source_low, source_high):
            def report(stage, value):
                fraction = min(1.0, max(0.0, (value - source_low) / (source_high - source_low)))
                progress(stage, low + fraction * (high - low))
            return report

        asr_path = diarization_path = wav_path
        preprocessing_report = None
        engine_start, diarization_end = 0.10, 0.40
        if enabled_chain or noise_reduction is not None or vocal_enhancement is not None:
            from .vst_host import VSTCancelled
            from .audio_preprocessing import process_preprocessing

            raw_path = Path(directory) / "vst-original-48k.wav"
            processed_path = Path(directory) / "vst-processed-48k.wav"
            asr_path = Path(directory) / "vst-processed-16k.wav"
            progress("오디오 사전처리용 48 kHz 오디오 준비", 0.11)
            prepare_preprocessing_audio(media_path, audio_track, raw_path, cancelled)
            _checkpoint(cancelled)
            try:
                preprocessing_report = process_preprocessing(
                    raw_path, processed_path, enabled_chain, cancelled=cancelled,
                    progress=mapped_progress(0.12, 0.23, 0.0, 1.0),
                    noise_reduction=noise_reduction,
                    vocal_enhancement=vocal_enhancement, device=device,
                )
            except VSTCancelled as exc:
                raise AnalysisCancelled("오디오 사전처리 취소 요청을 처리했습니다.") from exc
            _checkpoint(cancelled)
            resample_preprocessing_audio(processed_path, asr_path, cancelled)
            if preprocessing.get("applyTo", "asr") == "both":
                diarization_path = asr_path
            engine_start, diarization_end = 0.25, 0.50
            progress("처리한 음성을 분석용 16 kHz로 준비", engine_start)

        # Detect turns before ASR, then unload Nemotron. Decode windows cover
        # the WHOLE audio, including overlap and any speech Nemotron missed.
        # This prevents one initial language choice from hiding another person
        # and bounds word alignment at speaker changes without shifting time.
        diarized = None
        if diarization:
            if diarization_provider == "nemotron":
                diarized = _diarize(diarization_path, device=device,
                                    progress=mapped_progress(engine_start, diarization_end, 0.67, 0.94),
                                    cancelled=cancelled)
            else:
                from .cloud_diarization import diarize_cloud, CloudDiarizationCancelled
                try:
                    diarized = diarize_cloud(diarization_path, language=language, consent=diarization_consent,
                                            get_key=get_diarization_key, cancelled=cancelled,
                                            progress=mapped_progress(engine_start, diarization_end, 0.0, 1.0))
                except CloudDiarizationCancelled as exc:
                    raise AnalysisCancelled(str(exc)) from None
        _checkpoint(cancelled)
        clips = speaker_change_clips(diarized, duration) if diarized is not None else None
        asr_progress = mapped_progress(diarization_end if diarization else engine_start, 0.94, 0.10, 0.64)
        if asr_provider == "local" and local_asr_engine == "qwen":
            from .qwen_asr import transcribe_qwen
            from .qwen_model_cache import resolve_qwen_model, resolve_qwen_aligner
            progress("선택한 Qwen 전사·시간 정렬 모델 준비", diarization_end if diarization else engine_start)
            qwen_path = Path(resolve_qwen_model(f"qwen3-asr-{qwen_model}"))
            _checkpoint(cancelled)
            aligner_path = Path(resolve_qwen_aligner())
            _checkpoint(cancelled)
            records = transcribe_qwen(asr_path, model_path=qwen_path, aligner_path=aligner_path, language=language,
                                      device=device, duration=duration, clip_timestamps=clips, progress=asr_progress,
                                      cancelled=cancelled, recognition_preview=recognition_preview,
                                      **({"vocabulary": terms} if terms else {}))
        elif is_local_cohere:
            from .cohere_local import transcribe

            records = transcribe(asr_path, model=cohere_model, language=language, device=cohere_device,
                                 progress=asr_progress, cancelled=cancelled, recognition_preview=recognition_preview)
        elif asr_provider == "local":
            silence_warnings: list[str] = []
            records = _transcribe(asr_path, model_name=whisper_model, language=language, device=device,
                                  duration=duration, clip_timestamps=clips, progress=asr_progress,
                                  **({"recognition_preview": recognition_preview} if recognition_preview is not None else {}),
                                  **({"vocabulary": terms} if terms else {}),
                                  cancelled=cancelled, silence_warnings=silence_warnings)
        else:
            from .cloud_asr import transcribe_cloud, CloudASRCancelled

            try:
                records = transcribe_cloud(asr_path, provider=asr_provider, model=provider_model,
                                           language=language, consent=cloud_consent, get_key=get_provider_key,
                                           progress=asr_progress, cancelled=cancelled,
                                           recognition_preview=recognition_preview,
                                           **({"vocabulary": terms} if terms else {}))
            except CloudASRCancelled as exc:
                raise AnalysisCancelled(str(exc)) from None
        _checkpoint(cancelled)
        progress("단어·화자 시간 연결 및 검수 표시", 0.96)
        result = build_result(records, diarized, duration=duration, speaker_count=speaker_count, mode=mode,
                              speaker_boundary_ms=speaker_boundary_ms, diarization_provider=diarization_provider,
                              audio_track=audio_track, cancelled=cancelled)
        if asr_provider == "local" and local_asr_engine == "whisper":
            result["warnings"].extend(silence_warnings)
        if is_local_cohere:
            result["warnings"].append("로컬 Cohere Transcribe 2에서 선택한 트랙의 음성을 전사했습니다.")
            if cohere_device != device:
                result["warnings"].append("로컬 Cohere 실행환경을 CPU용으로 설치했으므로 전사는 CPU에서 실행했습니다.")
        if requested_terms and not terms:
            result["warnings"].append(VOCABULARY_UNSUPPORTED)
        if asr_provider != "local":
            result["warnings"].append(f"{asr_provider} 클라우드에서 선택한 트랙의 음성을 전사했습니다.")
        if diarization:
            result["warnings"].append("Nemotron 화자 구분을 이 기기에서 실행했습니다." if diarization_provider == "nemotron" else
                                      "Deepgram API에서 선택한 트랙의 화자를 구분했습니다. 선택한 음성 인식과 별도의 유료 요청입니다.")
        if channels > 1:
            result["warnings"].insert(0, f"선택한 오디오 트랙 #{audio_track}의 {channels}개 채널을 분석용 모노로 변환했습니다. 원본과 다른 트랙은 보존했습니다.")
        if preprocessing_report is not None:
            target = "음성 인식과 화자 구분" if diarization and preprocessing.get("applyTo", "asr") == "both" else "음성 인식"
            stages = []
            if vocal_enhancement is not None:
                stages.append("Demucs 보컬 강화")
            if noise_reduction is not None:
                stages.append("RNNoise 소음 제거")
            if enabled_chain:
                stages.append(f"VST 체인 {len(enabled_chain)}개")
            description = " 후 ".join(stages)
            result["warnings"].append(f"{description}를 {target}에 적용했습니다. 원본 미디어와 자막 시간 기준은 유지했습니다.")
            if diarization and preprocessing.get("applyTo", "asr") != "both":
                result["warnings"].append("화자 구분은 처리 전 원본 음성으로 실행했습니다.")
            result["warnings"].extend(str(warning) for warning in preprocessing_report.get("warnings", []))
            result["preprocessing"] = {"applyTo": preprocessing.get("applyTo", "asr"), "report": preprocessing_report}
        _checkpoint(cancelled)
        progress("분석 완료", 1.0)
        return result
