"""Experimental short-window separation and local-only candidate transcription.

Model streams are unordered. Optional voice matches are review suggestions only.
All returned caption/word times use the original media clock.
"""
from __future__ import annotations

from contextlib import contextmanager
import gc
import importlib
import math
from pathlib import Path
import shutil
import uuid
import wave

from . import overlap_model_cache as cache
from .inference import AnalysisCancelled, _checkpoint, _run, _whisper_class
from .vocabulary import validate_vocabulary

SAMPLE_RATE = 8000
MIN_SECONDS = 2
MAX_SECONDS = 20
_WHISPER_MODELS = {"tiny", "base", "small", "medium", "large-v3", "large-v3-turbo", "turbo"}


def _runtime():
    try:
        torch = importlib.import_module("torch")
        audio = importlib.import_module("torchaudio")
        speechbrain = importlib.import_module("speechbrain")
        if speechbrain.__version__ != "1.1.2" or audio.__version__.split("+")[0] != "2.11.0" or not torch.__version__.startswith("2.11."):
            raise ImportError("Expected SpeechBrain 1.1.2, TorchAudio 2.11.0 and PyTorch 2.11")
        dual_path = importlib.import_module("speechbrain.lobes.models.dual_path")
        separation = importlib.import_module("speechbrain.inference.separation")
        checkpoints = importlib.import_module("speechbrain.utils.checkpoints")
        return torch, dual_path, separation.SepformerSeparation, checkpoints.hook_on_loading_state_dict_checkpoint
    except Exception as exc:
        raise RuntimeError("겹침 분리 실행환경이 필요합니다. backend[separation]의 SpeechBrain 1.1.2·TorchAudio 2.11.0·PyTorch 2.11을 준비하세요. "
                           + f"{type(exc).__name__}: {str(exc)[:250]}") from exc


def model_status() -> dict:
    """Check imports and local checkpoint integrity, without network/model loads."""
    try:
        _runtime()
        _whisper_class()
    except RuntimeError as exc:
        return {"runtimeAvailable": False, "ready": False, "issue": str(exc)}
    missing = cache.invalid_files()
    return {"runtimeAvailable": True, "ready": not missing,
            "issue": "겹침 분리 모델 준비가 필요합니다: " + ", ".join(missing) if missing else None}


def prepare_model(*, progress, cancelled) -> dict:
    _checkpoint(cancelled)
    _runtime()
    _whisper_class()
    cache.prepare_model_files(progress=progress, cancelled=cancelled)
    return {"runtimeAvailable": True, "ready": True, "issue": None,
            "model": cache.MODEL_ID, "revision": cache.REVISION}


def _load_separator(directory: Path, cancelled):
    torch, network, separator_class, patch_state = _runtime()
    _checkpoint(cancelled)
    encoder = network.Encoder(kernel_size=16, out_channels=256)
    def transformer():
        return network.SBTransformerBlock(num_layers=8, d_model=256, nhead=8, d_ffn=1024,
            dropout=0, use_positional_encoding=True, norm_before=True)
    masknet = network.Dual_Path_Model(num_spks=2, in_channels=256, out_channels=256,
        num_layers=2, K=250, intra_model=transformer(), inter_model=transformer(), norm="ln",
        linear_layer_after_inter_intra=False, skip_around_intra=True)
    decoder = network.Decoder(in_channels=256, out_channels=1, kernel_size=16, stride=8, bias=False)
    modules = {"encoder": encoder, "masknet": masknet, "decoder": decoder}
    for name, module in modules.items():
        _checkpoint(cancelled)
        state = torch.load(directory / f"{name}.ckpt", map_location="cpu", weights_only=True)
        module.load_state_dict(patch_state(state), strict=True)
        module.eval()
    _checkpoint(cancelled)
    model = separator_class(modules=modules, hparams={"num_spks": 2, "sample_rate": SAMPLE_RATE},
                            run_opts={"device": "cpu"})
    return torch, model


def _extract_original(source: Path, track: int, first: int, frames: int, destination: Path, cancelled,
                      *, sample_rate: int = SAMPLE_RATE, fast_seek: bool = False):
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("FFmpeg가 필요합니다.")
    seek = []
    if fast_seek:
        # Short overlap comparisons and their reference clips use bounded
        # preroll. Keep the source timestamps, including delayed-track silence.
        start, end = first / sample_rate, (first + frames) / sample_rate
        seek = ["-ss", f"{max(0., start - 1):.9f}"]
        filters = (f"atrim=start={start:.9f}:end={end:.9f},asetpts=PTS-({start:.9f})/TB,"
                   f"aresample={sample_rate}:async=1:min_hard_comp=0.002:first_pts=0,")
    else:
        # Word editing requires identical samples to the full decode. Resample
        # before trimming to preserve filter phase and timestamp discontinuities.
        filters = (f"aresample={sample_rate}:async=1:first_pts=0,"
                   f"atrim=start_sample={first}:end_sample={first + frames},asetpts=PTS-STARTPTS,")
    filters += f"apad=whole_len={frames},atrim=end_sample={frames}"
    _run([ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-threads", "2",
          "-copyts", "-start_at_zero", *seek,
          "-protocol_whitelist", "file,pipe", "-i", str(source),
          "-map", f"0:{track}", "-vn", "-sn", "-dn", "-filter_threads", "1", "-af", filters,
          "-ac", "1", "-ar", str(sample_rate), "-c:a", "pcm_s16le", str(destination)], cancelled)
    with wave.open(str(destination), "rb") as audio:
        if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth(), audio.getnframes()) != (sample_rate, 1, 2, frames):
            raise RuntimeError("원본 비교 음성의 샘플 수가 선택 구간과 일치하지 않습니다.")


def _read_pcm(path: Path):
    import numpy as np
    with wave.open(str(path), "rb") as audio:
        return np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2").astype("float32") / 32768.0


def _write_pcm(path: Path, values, rate: int = SAMPLE_RATE):
    import numpy as np
    pcm = np.round(np.clip(values, -1.0, 32767 / 32768) * 32768).astype("<i2")
    with wave.open(str(path), "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(rate)
        output.writeframes(pcm.tobytes())


def _separate(samples, directory: Path, cancelled):
    import numpy as np
    torch = separator = output = None
    try:
        torch, separator = _load_separator(directory, cancelled)
        _checkpoint(cancelled)
        with torch.inference_mode():
            output = separator.separate_batch(torch.from_numpy(samples).unsqueeze(0))
        _checkpoint(cancelled)
        result = output.detach().cpu().numpy()
        if result.shape != (1, len(samples), 2) or not np.isfinite(result).all():
            raise RuntimeError("분리 모델이 유효한 두 음성을 반환하지 않았습니다.")
        return result[0].copy()
    finally:
        output = separator = torch = None
        gc.collect()


def _edge_streams(source, separated, rate: int) -> list[int] | None:
    """Order the two streams only when opposite voices dominate the edges.

    A guided request adds 1 s on each side. Check 20 ms frames 80–600 ms
    away from each boundary. The UI must independently check that these were
    solo turns of different detected speakers before offering a timing hint.
    """
    import numpy as np
    size = rate // 50
    if len(source) < 2.5 * rate or separated.shape != (len(source), 2):
        return None
    center = separated[rate:-rate]
    blocks = center[:len(center) // size * size].reshape(-1, size, 2)
    if int(((blocks ** 2).mean(1) > 10 ** -4.2).all(axis=1).sum()) < 8:
        return None
    order = []
    for start in (size * 20, len(source) - size * 46):
        src = source[start:start + size * 26].reshape(-1, size)
        two = separated[start:start + size * 26].reshape(-1, size, 2)
        power = (src ** 2).mean(axis=1)
        active = power > max(10 ** -4.2, float(np.quantile(power, .95)) * .01)
        strength = (two ** 2).mean(axis=1)
        correlation = (src[:, :, None] * two).mean(axis=1) / (np.sqrt(power[:, None] * strength) + 1e-10)
        # At least 12 dB of separation, sustained over 240 ms and 80% of
        # non-silent frames, with waveform agreement against the original.
        votes = (active[:, None] & (strength > 15.85 * strength[:, ::-1])
                 & (np.abs(correlation) > .8)).sum(axis=0)
        winner = int(votes.argmax())
        if votes[winner] < max(12, .8 * active.sum()):
            return None
        order.append(winner)
    return order if order[0] != order[1] else None


def _resolve_local_whisper(name: str) -> Path:
    from . import model_cache
    name = "large-v3-turbo" if name == "turbo" else name
    if name not in _WHISPER_MODELS:
        raise ValueError("지원하지 않는 Whisper 모델입니다.")
    local = model_cache._local_model_root() / name
    if model_cache._complete_model(local, name):
        return local.resolve()
    try:
        cached = Path(model_cache._download_model(name, local_files_only=True))
        if model_cache._complete_model(cached, name):
            return cached.resolve()
    except (OSError, ValueError):
        pass
    raise RuntimeError(f"선택한 Whisper {name} 모델이 이 기기에 없습니다. 먼저 모델 준비를 완료하세요. 겹침 복구는 모델을 자동 다운로드하지 않습니다.")


def _finite(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if math.isfinite(value) else None


def _caption_records(records, *, offset: float, duration: float, index: int, sample_rate: int = SAMPLE_RATE) -> list[dict]:
    result = []
    # Quantized outer bounds avoid floating addition rounding one ULP outside
    # the returned sample-exact end, which the client validates strictly.
    source_end = round(offset * sample_rate + duration * sample_rate) / sample_rate
    for record in records:
        start, end = _finite(record.get("start")), _finite(record.get("end"))
        text = record.get("text")
        if start is None or end is None or not isinstance(text, str) or not text.strip():
            continue
        start, end = max(0.0, start), min(duration, end)
        if end <= start:
            continue
        absolute_start, absolute_end = offset + start, min(source_end, offset + end)
        if absolute_end <= absolute_start:
            continue
        words = []
        uncertain = False
        for word in record.get("words") or []:
            left, right = _finite(word.get("start")), _finite(word.get("end"))
            if left is None or right is None or not isinstance(word.get("text"), str):
                continue
            left, right = max(start, left), min(end, right)
            if right <= left:
                continue
            absolute_left, absolute_right = max(absolute_start, offset + left), min(absolute_end, offset + right)
            if absolute_right <= absolute_left:
                continue
            item = {"start": absolute_left, "end": absolute_right, "text": word["text"]}
            probability = _finite(word.get("probability"))
            if probability is not None:
                item["probability"] = max(0.0, min(1.0, probability))
            uncertain = uncertain or bool(word.get("_speechUncertain"))
            words.append(item)
        result.append({"id": f"overlap-{index}-{uuid.uuid4().hex}", "start": absolute_start,
            "end": absolute_end, "text": text.strip(), "speakerId": None,
            "reasons": ["overlap", "unassigned", *(["speech_uncertain"] if uncertain else [])],
            "reviewed": False, **({"words": words} if words else {})})
    return result


def _release_whisper(model):
    unload = getattr(getattr(model, "model", None), "unload_model", None)
    if callable(unload):
        try:
            unload()
        except Exception:
            pass


@contextmanager
def _whisper_session(path: Path):
    """One lazy, job-local decoder for the pair, including cancellation."""
    model = None

    def get_model():
        nonlocal model
        if model is None:
            model = _whisper_class()(str(path), device="cpu", compute_type="int8", local_files_only=True)
        return model

    try:
        yield get_model
    finally:
        _release_whisper(model)
        model = None
        gc.collect()


def _transcribe_candidate(path: Path, *, model_path: Path, language: str, vocabulary: list[str], duration: float,
                          progress, cancelled, get_model=None) -> tuple[list[dict], list[str]]:
    from .speech_activity import SpeechActivityCancelled, SpeechActivityGate
    terms = validate_vocabulary(vocabulary)
    model = segments = gate = None
    try:
        _checkpoint(cancelled)
        model = get_model() if get_model else _whisper_class()(str(model_path), device="cpu", compute_type="int8", local_files_only=True)
        _checkpoint(cancelled)
        if terms:
            hint_tokens = model.hf_tokenizer.encode(" " + ", ".join(terms), add_special_tokens=False).ids
            hint_limit = model.max_length // 2 - 1
            if len(hint_tokens) > hint_limit:
                raise ValueError(f"Whisper 용어 힌트는 이 모델에서 {hint_limit}토큰까지 지원합니다. "
                                 "용어를 줄이세요. 용어를 자동으로 자르지 않습니다.")
        segments, _ = model.transcribe(str(path), language=None if language == "auto" else language,
            task="transcribe", multilingual=False, word_timestamps=True, vad_filter=False,
            condition_on_previous_text=False, beam_size=5,
            **({"hotwords": ", ".join(terms)} if terms else {}))
        gate = SpeechActivityGate(path, cancelled)
        records = []
        for segment in segments:
            _checkpoint(cancelled)
            words = []
            dropped = False
            for word in segment.words or []:
                verdict = gate.classify(word.start, word.end, getattr(word, "probability", None))
                if verdict == "silence":
                    dropped = True
                    continue
                item = {"start": word.start, "end": word.end, "text": word.word,
                        "probability": getattr(word, "probability", None)}
                if verdict == "uncertain":
                    item["_speechUncertain"] = True
                words.append(item)
            keep = bool(words) if segment.words else gate.classify(segment.start, segment.end) != "silence"
            if keep:
                records.append({"start": segment.start, "end": segment.end,
                    "text": "".join(word["text"] for word in words) if dropped else segment.text, "words": words})
            progress("분리 후보를 CPU Whisper로 재전사", min(1.0, max(0.0, segment.end / duration)))
        _checkpoint(cancelled)
        return records, gate.warnings()
    except SpeechActivityCancelled:
        raise AnalysisCancelled("겹침 구간 재전사를 취소했습니다.") from None
    finally:
        if gate is not None:
            gate.close()
        if segments is not None and callable(getattr(segments, "close", None)):
            segments.close()
        if get_model is None:
            _release_whisper(model)
        model = segments = gate = None


def recover_overlap(media_path: Path, *, audio_track: int, start: float, end: float, whisper_model: str,
                    language: str, vocabulary: list[str], output_dir: Path, progress, cancelled,
                    references: list[dict] | None = None, separator: str = "sepformer") -> dict:
    """Preserve originals; publish only after both candidate streams complete."""
    import numpy as np
    _checkpoint(cancelled)
    if (isinstance(audio_track, bool) or not isinstance(audio_track, int) or not 0 <= audio_track <= 4096
            or _finite(start) is None or _finite(end) is None or start < 0
            or not MIN_SECONDS - 1e-9 <= end - start <= MAX_SECONDS + 1e-9):
        raise ValueError("겹침 복구는 원본의 2–20초 구간과 유효한 오디오 트랙이 필요합니다.")
    if not isinstance(language, str) or (language != "auto" and not (2 <= len(language) <= 10 and language.replace("-", "").isalpha())):
        raise ValueError("지원하는 언어 코드 또는 auto를 선택하세요.")
    vocabulary = validate_vocabulary(vocabulary)
    media_path, output_dir = Path(media_path), Path(output_dir)
    if not media_path.is_file():
        raise ValueError("원본 미디어가 없습니다.")
    # The manager supplies an app-owned job directory. Refuse preexisting files,
    # links, and any destination equal to the input before writing or cleanup.
    if output_dir.is_symlink() or (output_dir.exists() and (not output_dir.is_dir() or any(output_dir.iterdir()))):
        raise ValueError("겹침 복구 출력에는 비어 있는 작업 폴더가 필요합니다.")
    if media_path.resolve().is_relative_to(output_dir.resolve()):
        raise ValueError("원본 미디어가 있는 폴더에 결과를 쓸 수 없습니다.")
    if separator == "sepformer":
        directory = cache.require_model()
        _runtime()
        model_id, revision, rate, separate = cache.MODEL_ID, cache.REVISION, SAMPLE_RATE, _separate
    elif separator == "mossformer2":
        from . import mossformer
        directory = mossformer.require_model()
        model_id, revision, rate, separate = (mossformer.MODEL_ID, mossformer.REVISION,
                                               mossformer.SAMPLE_RATE, mossformer.separate)
    else:
        raise ValueError("지원하지 않는 겹침 분리 모델입니다.")
    whisper_path = _resolve_local_whisper(whisper_model)
    # Round both edges toward the preceding sample so a range ending on
    # the last media frame cannot extend past the source clock on import.
    def sample_at(t):
        index = round(t * rate)
        return index if index / rate <= t else index - 1
    first, last = sample_at(start), sample_at(end)
    first = max(0, last - min(MAX_SECONDS * rate, max(MIN_SECONDS * rate, last - first)))
    frames, offset = last - first, first / rate
    duration = frames / rate
    warnings = ["실험적 2인 분리입니다. 두 후보의 순서는 화자 신원이 아니며 원본 대사 복원이나 한국어 정확도를 보장하지 않습니다.",
                "MossFormer2는 두 음성을 16 kHz로 분리합니다. 배경음이나 세 명 이상이 섞이면 결과가 부정확할 수 있습니다."
                if separator == "mossformer2" else "분리 모델은 8 kHz WSJ0-2Mix 학습 모델입니다. 음악·고함·웃음·3인 이상 동시 발화에서는 대사가 손상되거나 섞일 수 있습니다.",
                "원본 자막은 유지했습니다. 분리 음성과 후보 문장을 원본과 비교해 직접 검수하세요."]
    output_dir.mkdir(parents=True, exist_ok=True)
    owned = [output_dir / name for name in ("original.wav", "stream-1.wav", "stream-2.wav", "asr-1.wav", "asr-2.wav")]
    try:
        progress("원본 시간축에서 선택 구간 준비", .03)
        _extract_original(media_path, audio_track, first, frames, owned[0], cancelled,
                          sample_rate=rate, fast_seek=True)
        _checkpoint(cancelled)
        samples = _read_pcm(owned[0])
        if len(samples) != frames or not np.isfinite(samples).all() or np.max(np.abs(samples)) <= 1 / 32768:
            raise RuntimeError("선택 구간이 무음이거나 유효한 음성 샘플이 없습니다.")
        progress("MossFormer2로 두 후보 음성 분리 (CPU)" if separator == "mossformer2" else "SepFormer로 두 후보 음성 분리 (CPU)", .12)
        separated = separate(samples, directory, cancelled)
        # Defensive validation also protects alternate/injected model adapters.
        if separated.shape != (frames, 2) or not np.isfinite(separated).all() or np.max(np.abs(separated)) <= 1 / 32768:
            raise RuntimeError("분리 모델의 출력이 유효하지 않거나 모두 무음입니다.")
        peak = float(np.max(np.abs(separated)))
        if peak > .999:
            separated *= .999 / peak
            warnings.append("PCM 클리핑을 막기 위해 두 후보에 같은 감쇠율을 적용했습니다. 후보 간 상대 음량은 유지했습니다.")
        for index in range(2):
            _write_pcm(owned[index + 1], separated[:, index], rate)
        edge_streams = _edge_streams(samples, separated, rate)
        del separated, samples
        _checkpoint(cancelled)
        progress("분리 완료·재전사 준비", .48)
        streams = []
        asr_paths = owned[1:3] if rate == 16000 else owned[3:]
        with _whisper_session(whisper_path) as get_model:
            for index in range(2):
                _checkpoint(cancelled)
                asr = asr_paths[index]
                if rate != 16000:
                    ffmpeg = shutil.which("ffmpeg")
                    if not ffmpeg:
                        raise RuntimeError("FFmpeg가 필요합니다.")
                    _run([ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-threads", "2",
                          "-protocol_whitelist", "file,pipe", "-i", str(owned[index + 1]), "-vn", "-sn", "-dn",
                          "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(asr)], cancelled)
                candidate = _read_pcm(owned[index + 1])
                if np.max(np.abs(candidate)) <= 1 / 32768:
                    records, notices = [], [f"분리 후보 {index + 1}이 무음이어서 재전사를 실행하지 않았습니다."]
                else:
                    records, notices = _transcribe_candidate(asr, model_path=whisper_path, language=language,
                        vocabulary=vocabulary, duration=duration, cancelled=cancelled,
                        get_model=get_model, progress=lambda stage, fraction, index=index: progress(stage, .5 + .2 * (index + fraction)))
                warnings.extend(notices)
                streams.append({"index": index, "audioFile": owned[index + 1].name,
                                "captions": _caption_records(records, offset=offset, duration=duration, index=index, sample_rate=rate)})
        if references:
            _checkpoint(cancelled)
            progress("확인한 목소리와 분리 후보 비교", .92)
            try:
                from .voice_embedding import match_overlap_streams
                matches = match_overlap_streams(media_path, audio_track=audio_track, references=references,
                    start=start, end=end, streams=asr_paths, cancelled=cancelled)
                for stream, match in zip(streams, matches, strict=True):
                    stream["voiceMatch"] = match
            except AnalysisCancelled:
                raise
            except Exception:
                _checkpoint(cancelled)
                warnings.append("기준 목소리를 비교할 수 없습니다. 두 후보의 음성을 직접 확인하세요.")
        for asr in owned[3:]:
            asr.unlink(missing_ok=True)
        _checkpoint(cancelled)
        progress("분리 후보 준비 완료", 1.0)
        return {"model": model_id, "revision": revision, "start": offset,
                "end": last / rate, "originalFile": "original.wav", "streams": streams, "warnings": warnings,
                **({"edgeStreams": edge_streams} if edge_streams else {})}
    except BaseException:
        for path in owned:
            path.unlink(missing_ok=True)
        raise
