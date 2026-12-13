"""Compare cached samples with a full FFmpeg decode, including source gaps."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import wave

import pytest

from voicesubsep import word_audio
from voicesubsep.inference import AnalysisCancelled
from voicesubsep.media_cache import signature
from voicesubsep.overlap_recovery import _extract_original
from voicesubsep.word_audio import SAMPLE_RATE as RATE, WINDOW_NAME, extract_selection


def _register(path):
    (path.parent / "metadata.json").write_text(json.dumps({
        "id": path.parent.name, "storedName": path.name, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "fileSignature": signature(path), "bytes": path.stat().st_size,
    }), encoding="utf-8")


def _paths(root: Path):
    source = root / "media" / ("a" * 32) / "source.mkv"
    preview = root / "speech-tools" / ("b" * 32) / "original.wav"
    source.parent.mkdir(parents=True)
    preview.parent.mkdir(parents=True)
    return source, preview


def _read(path):
    with wave.open(str(path), "rb") as audio:
        assert (audio.getframerate(), audio.getsampwidth(), audio.getnchannels()) == (RATE, 2, 1)
        return audio.readframes(audio.getnframes())


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="FFmpeg required")
def test_late_audio_matches_whole_file_decode_with_timestamp_gap_and_delayed_track(tmp_path, monkeypatch):
    source, preview = _paths(tmp_path)
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
                    "-f", "lavfi", "-i", "sine=frequency=743:sample_rate=44100:duration=96",
                    "-f", "lavfi", "-i", "sine=frequency=557:sample_rate=48000:duration=94",
                    "-filter_complex", "[1:a]asetpts='PTS+(0.8+gte(T,65))/TB'[late]",
                    "-map", "0:a", "-map", "[late]", "-c:a", "pcm_s16le", str(source)], check=True)
    _register(source)
    expected = tmp_path / "whole.wav"
    _extract_original(source, 1, 0, 96 * RATE, expected, lambda: False, sample_rate=RATE)
    whole = _read(expected)
    assert not any(whole[RATE // 2:RATE])
    assert not any(whole[132 * RATE:133 * RATE])
    assert any(whole[134 * RATE:135 * RATE])
    calls = []

    def decode(*args, **kwargs):
        calls.append(args[1])
        _extract_original(*args, **kwargs)

    monkeypatch.setattr(word_audio, "_extract_original", decode)
    for start, length in [(64 * RATE + 37, RATE * 4), (66 * RATE, RATE // 4), (78 * RATE + 3, RATE)]:
        extract_selection(source, 1, start, length, preview, lambda: False)
        assert _read(preview) == whole[2 * start:2 * (start + length)]
    assert calls == [1]
    cache = source.parent / WINDOW_NAME
    assert cache.stat().st_size <= 60 * RATE * 2 + 40
    assert list(preview.parent.iterdir()) == [preview]
    extract_selection(source, 0, 66 * RATE, RATE // 4, preview, lambda: False)
    assert calls == [1, 0] and any(_read(preview))
    cache.write_bytes(b"truncated")
    extract_selection(source, 0, 66 * RATE, RATE // 4, preview, lambda: False)
    assert calls == [1, 0, 0] and any(_read(preview))
    with pytest.raises(AnalysisCancelled):
        extract_selection(source, 0, 66 * RATE, RATE // 4, preview, lambda: True)


def test_source_changes_and_direct_paths_do_not_reuse_cached_audio(tmp_path, monkeypatch):
    source, preview = _paths(tmp_path)
    calls = []

    def fake(path, track, start, frames, output, cancelled, *, sample_rate):
        calls.append(start)
        with wave.open(str(output), "wb") as audio:
            audio.setparams((1, 2, sample_rate, frames, "NONE", "not compressed"))
            audio.writeframes(path.read_bytes()[:2] * frames)

    monkeypatch.setattr(word_audio, "_extract_original", fake)
    source.write_bytes(b"ab")
    _register(source)
    extract_selection(source, 1, 90 * RATE, RATE, preview, lambda: False)
    assert _read(preview) == b"ab" * RATE
    source.write_bytes(b"cd1")
    _register(source)
    extract_selection(source, 1, 90 * RATE, RATE, preview, lambda: False)
    assert _read(preview) == b"cd" * RATE
    external = tmp_path / "external.mkv"
    external.write_bytes(b"ef")
    extract_selection(external, 1, 90 * RATE, RATE, preview, lambda: False)
    assert not (tmp_path / WINDOW_NAME).exists()
    extract_selection(source, 1, RATE, RATE, preview, lambda: False)
    assert calls == [75 * RATE, 75 * RATE, 90 * RATE, RATE]
