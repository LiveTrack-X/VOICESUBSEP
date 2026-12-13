"""Read media structure without mixing tracks or invoking a shell."""

from __future__ import annotations

import json
import math
import shutil
import subprocess
from fractions import Fraction
from pathlib import Path
from typing import Any, Callable

DURATION_SCAN_TIMEOUT = 180

MEDIA_EXTENSIONS = {
    ".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v", ".mp3", ".wav",
    ".m4a", ".aac", ".flac", ".ogg", ".opus", ".mpg", ".mpeg", ".ts",
    ".wma", ".aiff", ".aif", ".mts", ".m2ts",
}


def clean_name(filename: str | None) -> str:
    name = (filename or "media").replace("\\", "/").rsplit("/", 1)[-1]
    name = "".join(c for c in name if ord(c) >= 32 and ord(c) != 127).strip()
    if not name or len(name) > 255:
        raise ValueError("Media filename must contain 1 to 255 characters.")
    return name


def probe_media(path: Path) -> dict[str, Any]:
    binary = shutil.which("ffprobe")
    if binary is None:
        raise RuntimeError("FFprobe is not installed. Install FFmpeg and add its bin directory to PATH.")
    try:
        result = subprocess.run(
            [binary, "-v", "error", "-protocol_whitelist", "file,pipe", "-show_entries",
             "format=duration:stream=index,codec_type,codec_name,channels,duration,avg_frame_rate,width,height:stream_tags=title,language:stream_disposition=attached_pic:stream_side_data=rotation",
             "-of", "json", str(path)],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
            creationflags=subprocess.CREATE_NO_WINDOW if hasattr(subprocess, "CREATE_NO_WINDOW") else 0,
        )
    except subprocess.TimeoutExpired as exc:
        raise ValueError("Media inspection timed out. Use a valid local audio or video recording.") from exc
    if result.returncode != 0:
        raise ValueError("This file could not be read as audio or video by FFprobe.")
    try:
        return media_info(json.loads(result.stdout), duration_fallback=lambda: decoded_duration(path))
    except (json.JSONDecodeError, KeyError, TypeError) as exc:
        raise ValueError("FFprobe returned invalid media metadata.") from exc


def duration_probe_command(path: Path) -> list[str]:
    """Decode to the null muxer, retaining only small once-a-second progress records.

    Live MediaRecorder WebM files legitimately omit container/stream duration.
    Do not rewrite the recording or trust a duration supplied by the client.
    """
    binary = shutil.which("ffmpeg")
    if binary is None:
        raise RuntimeError("FFmpeg is required to inspect recordings without duration metadata.")
    return [binary, "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-nostats",
            "-stats_period", "1", "-threads", "1", "-filter_threads", "1", "-filter_complex_threads", "1",
            "-protocol_whitelist", "file,pipe", "-i", str(path),
            "-map", "0:a", "-map", "0:v?", "-sn", "-dn", "-threads", "1",
            "-progress", "pipe:1", "-f", "null", "-"]


def duration_from_progress(output: str) -> float:
    last = None
    for line in output.splitlines():
        if line.startswith("out_time_us="):
            try:
                value = line.split("=", 1)[1]
                last = int(value) / 1_000_000 if len(value) <= 20 else None
            except (ValueError, OverflowError):
                last = None
    if "progress=end" not in output.splitlines() or last is None or not math.isfinite(last) or last <= 0:
        raise ValueError("Media has no readable positive duration after decoding.")
    return last


def decoded_duration(path: Path) -> float:
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0)
    try:
        result = subprocess.run(duration_probe_command(path), stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                text=True, encoding="utf-8", errors="replace",
                                timeout=DURATION_SCAN_TIMEOUT, creationflags=flags, shell=False)
    except subprocess.TimeoutExpired as exc:
        raise ValueError("Recording duration inspection timed out after 180 seconds. Use a shorter recording or a file with duration metadata.") from exc
    if result.returncode != 0:
        raise ValueError("This recording could not be fully decoded to determine its duration.")
    return duration_from_progress(result.stdout)


def media_info(info: dict[str, Any], *, duration_fallback: Callable[[], float] | None = None) -> dict[str, Any]:
    """Normalize probe data; also used by the cancellable render probe."""
    try:
        streams = info.get("streams", [])
        durations = [info.get("format", {}).get("duration")]
        durations.extend(stream.get("duration") for stream in streams)
        seconds = []
        for value in durations:
            try:
                duration = float(value)
            except (TypeError, ValueError):
                continue
            if math.isfinite(duration) and duration > 0:
                seconds.append(duration)
        tracks = []
        for stream in streams:
            if stream.get("codec_type") != "audio":
                continue
            index = int(stream["index"])
            channels = int(stream.get("channels", 1))
            if not 0 <= index <= 4096 or not 1 <= channels <= 256:
                raise ValueError("Media has invalid audio stream metadata.")
            tags = stream.get("tags", {})
            title = str(tags.get("title", ""))[:120]
            language = str(tags.get("language", ""))[:20]
            label = title or f"Audio {index}"
            if language:
                label += f" · {language}"
            label += f" · {channels} ch"
            tracks.append({"index": index, "label": label, "channels": channels})
        if not tracks:
            raise ValueError("The media contains no audio track.")
        if len(tracks) > 64:
            raise ValueError("At most 64 audio tracks are supported.")
        # Validate tracks before an expensive scan. Normal files keep the fast metadata path.
        if not seconds and duration_fallback is not None:
            duration = duration_fallback()
            if math.isfinite(duration) and duration > 0:
                seconds.append(duration)
        if not seconds:
            raise ValueError("Media has no readable positive duration.")
        video = next((stream for stream in streams if stream.get("codec_type") == "video"
                      and not stream.get("disposition", {}).get("attached_pic")), None)
        rate = None
        rate_fraction = None
        if video is not None:
            try:
                fraction = Fraction(video.get("avg_frame_rate", "0/1"))
                candidate = float(fraction)
                rate = candidate if math.isfinite(candidate) and 0 < candidate <= 1000 else None
                rate_fraction = str(fraction) if rate else None
            except (ValueError, ZeroDivisionError, TypeError):
                pass
        dimensions = {}
        if video and video.get("width") and video.get("height"):
            width, height = int(video["width"]), int(video["height"])
            rotation = next((item.get("rotation") for item in video.get("side_data_list", []) if "rotation" in item), 0)
            if int(rotation) % 180 == 90:
                width, height = height, width
            dimensions = {"width": width, "height": height}
        return {"duration": max(seconds), "audioTracks": tracks, "hasVideo": video is not None, **dimensions,
                "frameRate": rate, "frameRateFraction": rate_fraction,
                "videoStream": int(video["index"]) if video is not None else None}
    except (json.JSONDecodeError, KeyError, TypeError) as exc:
        raise ValueError("FFprobe returned invalid media metadata.") from exc
