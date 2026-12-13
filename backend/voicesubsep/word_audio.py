"""Bounded, source-clock PCM reuse for adjacent late selections."""
from __future__ import annotations

from contextlib import suppress
from hashlib import sha256
import json
from pathlib import Path
import struct
import wave

from .inference import _checkpoint
from .media_cache import signature
from .overlap_recovery import _extract_original
from .storage import valid_id

SAMPLE_RATE = 16_000
MARGIN = 15 * SAMPLE_RATE
MAX_FRAMES = 60 * SAMPLE_RATE
WINDOW_NAME = "word-window-v1.pcm"
_START = struct.Struct("<Q")
_DIGEST_SIZE = 32
_LIMIT = MAX_FRAMES * 2 + _START.size + _DIGEST_SIZE


def _identity(source: Path, job: Path, track: int) -> bytes | None:
    """Use only application-owned media. The manager verified the full file
    against its project hash immediately before starting this worker."""
    folder = source.parent
    if (not valid_id(folder.name) or not valid_id(job.name) or source.stem != "source"
            or folder.parent.name != "media" or job.parent.name != "speech-tools"
            or job.parent.parent != folder.parent.parent):
        return None
    try:
        metadata = folder / "metadata.json"
        if (source.resolve(strict=True) != source or job.resolve(strict=True) != job
                or metadata.is_symlink() or metadata.stat().st_size > 1_048_576):
            return None
        info = json.loads(metadata.read_text(encoding="utf-8"))
        current = signature(source)
        if (not isinstance(info, dict) or info.get("id") != folder.name or info.get("storedName") != source.name
                or info.get("fileSignature") != current or info.get("bytes") != current[0]):
            return None
        digest = bytes.fromhex(info["sha256"])
        if len(digest) != _DIGEST_SIZE:
            return None
        return digest + str((current, track, SAMPLE_RATE)).encode("ascii")
    except (OSError, RuntimeError, ValueError, TypeError, KeyError):
        return None


def _cached(path: Path, key: bytes, first: int, end: int) -> bytes | None:
    if not path.is_file() or path.is_symlink():
        return None
    with path.open("rb") as stream:
        raw = stream.read(_LIMIT + 1)
    if not _DIGEST_SIZE + _START.size < len(raw) <= _LIMIT or len(raw) % 2:
        return None
    payload = raw[_DIGEST_SIZE:]
    if sha256(key + payload).digest() != raw[:_DIGEST_SIZE]:
        return None
    offset, = _START.unpack_from(payload)
    start_byte = _START.size + (first - offset) * 2
    end_byte = _START.size + (end - offset) * 2
    if _START.size <= start_byte < end_byte <= len(payload):
        return payload[start_byte:end_byte]
    return None


def extract_selection(source: Path, track: int, first: int, frames: int, destination: Path, cancelled):
    """Decode from source zero on misses, including initial silence and PTS
    gaps. Only the requested samples ever reach the model or preview endpoint.
    Keep one window per imported source, removed with its media cache entry."""
    _checkpoint(cancelled)
    source = Path(source)
    job, end = destination.parent, first + frames
    key = _identity(source, job, track) if first >= 30 * SAMPLE_RATE else None
    window = source.parent / WINDOW_NAME
    if key is not None and not window.is_symlink():
        try:
            selected = _cached(window, key, first, end)
            if selected is None:
                offset = first - MARGIN
                length = min(frames + 2 * MARGIN, MAX_FRAMES)
                decoded = job / "word-window.wav"
                try:
                    _extract_original(source, track, offset, length, decoded, cancelled, sample_rate=SAMPLE_RATE)
                    _checkpoint(cancelled)
                    with wave.open(str(decoded), "rb") as audio:
                        pcm = audio.readframes(length)
                finally:
                    with suppress(OSError):
                        decoded.unlink(missing_ok=True)
                if len(pcm) != length * 2:
                    raise ValueError("Incomplete PCM window.")
                selected = pcm[MARGIN * 2:(MARGIN + frames) * 2]
                payload = _START.pack(offset) + pcm
                # Write beside the job first, so interrupted jobs cannot
                # damage an existing cache or leave orphaned media files.
                with suppress(OSError):
                    temp = job / "word-window.tmp"
                    temp.write_bytes(sha256(key + payload).digest() + payload)
                    temp.replace(window)
            _checkpoint(cancelled)
            if _identity(source, job, track) == key and len(selected) == frames * 2:
                with wave.open(str(destination), "wb") as audio:
                    audio.setparams((1, 2, SAMPLE_RATE, frames, "NONE", "not compressed"))
                    audio.writeframes(selected)
                return
        except (OSError, ValueError, RuntimeError, wave.Error, EOFError):
            # Corrupt cache, short source or insufficient scratch space.
            _checkpoint(cancelled)
    _extract_original(source, track, first, frames, destination, cancelled, sample_rate=SAMPLE_RATE)
