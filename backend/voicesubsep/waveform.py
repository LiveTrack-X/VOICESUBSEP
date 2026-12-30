"""Bounded peak summaries; full recordings never enter browser or Python RAM."""
from __future__ import annotations
import base64
import math
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading

from .media_cache import signature


PEAKS_VERSION = 2


class Waveforms:
    def __init__(self, storage):
        self.storage = storage
        # Reserve one slot for each view. A long timeline scan must not block
        # short requests in the word editor, or the other way around.
        self._active: dict[str, str] = {}
        self._mutex = threading.RLock()

    def referenced_media_ids(self):
        with self._mutex:
            return set(self._active.values())

    def get(self, media_id: str, audio_track: int, points: int = 2000, *,
            start: float | None = None, end: float | None = None, preview: bool = False, viewport: bool = False):
        if viewport and (preview or start is None or end is None):
            raise ValueError("Timeline detail requires a bounded peak range.")
        if preview and (start is None or end is None):
            raise ValueError("Audio preview requires a bounded waveform range.")
        if not 128 <= points <= 4000:
            raise ValueError("Choose between 128 and 4000 waveform points.")
        with self.storage.media_lock:
            metadata, source = self.storage.get_media(media_id)
            if audio_track not in {t["index"] for t in metadata["audioTracks"]}:
                raise ValueError("Select an audio track in this recording.")
            duration = metadata["duration"]
            # Word-level requests are transient. Only cache the whole-file
            # summary, so moving through thousands of cues cannot fill the disk.
            cache = None
            if start is None and end is None:
                cache = source.parent / f"waveform-{audio_track}-{points}.json"
            else:
                limit = 300 if viewport else 30  # Timeline peaks only, never PCM.
                if (start is None or end is None or not 0 <= start < end <= duration
                        or not 0.001 - 1e-9 <= end - start <= limit + 1e-9):
                    raise ValueError(f"Choose a waveform range within the recording, up to {limit} seconds.")
                duration = end - start
            source_signature = signature(source)
            if cache:
                try:
                    saved = self.storage.read_json(cache)
                    if saved.get("version") == PEAKS_VERSION and saved.get("sourceSignature") == source_signature:
                        return saved["waveform"]
                except (OSError, ValueError, KeyError):
                    pass
            slot = "timeline" if cache else "viewport" if viewport else "detail"
            with self._mutex:
                if slot in self._active:
                    raise OverflowError("Another waveform is being prepared. Try again shortly.")
                self._active[slot] = media_id
        try:
            value = {"mediaId": media_id, "audioTrack": audio_track, "duration": duration}
            if preview:
                value["pcm16le"] = preview_pcm(source, start, duration, audio_track)
                value["sampleRate"] = 16000
            else:
                value["peaks"] = extract_peaks(source, duration=duration, audio_track=audio_track, points=points, start=start)
            if start is not None:
                value["start"] = start
            with self.storage.media_lock:
                if signature(source) != source_signature:
                    raise ValueError("The source changed while preparing its waveform.")
                if cache:
                    self.storage.write_json(cache, {"version": PEAKS_VERSION, "sourceSignature": source_signature, "waveform": value})
            return value
        finally:
            with self._mutex:
                del self._active[slot]


def preview_pcm(source: Path, start: float, duration: float, track: int) -> str:
    """One transient mono window for both measurement and sample-accurate A/B playback."""
    if not 0 < duration <= 30 + 1e-9:
        raise ValueError("Audio preview is limited to 30 seconds.")
    binary = shutil.which("ffmpeg")
    if not binary:
        raise RuntimeError("FFmpeg is required to preview audio.")
    frames = round(duration * 16000)
    filters = (f"atrim=start={start:.9f}:end={start + duration:.9f},asetpts=PTS-({start:.9f})/TB,"
               "aresample=16000:async=1:min_hard_comp=0.002:first_pts=0,aformat=channel_layouts=mono,"
               f"apad=whole_len={frames},atrim=end_sample={frames}")
    try:
        proc = subprocess.run([binary, "-v", "error", "-nostdin", "-threads", "2", "-copyts", "-start_at_zero",
                               "-ss", f"{max(0., start - 1):.9f}", "-protocol_whitelist", "file,pipe",
                               "-i", str(source), "-map", f"0:{track}", "-vn", "-sn", "-dn", "-filter_threads", "1",
                               "-af", filters, "-f", "s16le", "pipe:1"], stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, timeout=30, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError("Audio preview timed out.") from exc
    if proc.returncode or len(proc.stdout) != frames * 2:
        raise ValueError("Could not decode the requested audio window.")
    return base64.b64encode(proc.stdout).decode("ascii")


def extract_peaks(source: Path, *, duration: float, audio_track: int, points: int, start: float | None = None):
    binary = shutil.which("ffmpeg")
    if not binary:
        raise RuntimeError("FFmpeg is required to prepare waveforms.")
    # FFmpeg computes a peak for each time bin. Only at most 4000 metadata
    # records are retained; file-backed pipes keep long recordings bounded.
    samples_per_bin = max(1, math.ceil(duration * 8000 / points))
    # Honor short joins and gaps at container timestamps. FFmpeg's default
    # 100 ms correction threshold can move several peaks at word-level zoom.
    filters = (f"aresample=8000:async=1:min_hard_comp=0.002:first_pts=0,aformat=channel_layouts=mono,"
               f"apad=whole_dur={duration:.9f},atrim=duration={duration:.9f},"
               f"asetnsamples=n={samples_per_bin}:p=1,"
               "astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level,"
               "ametadata=mode=print:key=lavfi.astats.Overall.Peak_level:file=-")
    seek = []
    if start is not None:
        # Seek before opening the input. Trim preroll against the source clock,
        # retaining a delayed track's initial silence within the selected window.
        seek = ["-ss", f"{max(0., start - 1):.9f}"]
        filters = (f"atrim=start={start:.9f}:end={start + duration:.9f},"
                   f"asetpts=PTS-({start:.9f})/TB," + filters)
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    # Background overviews may yield to other work. A bounded foreground
    # window has a 30 s deadline and should not starve behind model inference.
    if not seek:
        flags |= getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0)
    with tempfile.TemporaryFile() as output, tempfile.TemporaryFile() as errors:
        try:
            completed = subprocess.run([binary, "-hide_banner", "-loglevel", "error", "-nostdin", "-threads", "2",
                "-copyts", "-start_at_zero", *seek, "-protocol_whitelist", "file,pipe", "-i", str(source),
                "-map", f"0:{audio_track}", "-vn", "-sn", "-dn", "-filter_threads", "1",
                "-af", filters, "-f", "null", "-"], stdout=output, stderr=errors, timeout=30 if seek else 180,
                creationflags=flags, check=False)
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("Waveform preparation timed out. The recording can still be edited.") from exc
        if completed.returncode:
            raise ValueError("The waveform could not be decoded for this recording.")
        if output.tell() > 2 * 1024**2:
            raise ValueError("The waveform response exceeded its bounded size.")
        output.seek(0)
        values = re.findall(rb"lavfi\.astats\.Overall\.Peak_level=([^\r\n]+)", output.read())
    peaks = []
    for raw in values[:points]:
        try:
            db = float(raw)
            amplitude = min(1.0, max(0.0, 10 ** (db / 20))) if math.isfinite(db) else 0.0
        except (ValueError, OverflowError):
            amplitude = 0.0
        peaks.append(round(amplitude, 5))
    if not values:
        raise ValueError("The waveform contained no audio samples.")
    # Bins use a rounded sample count; expose their actual duration so drawing
    # remains on the original timeline rather than stretching the last bin.
    return {"values": peaks, "secondsPerPoint": samples_per_bin / 8000, "requestedPoints": points}
