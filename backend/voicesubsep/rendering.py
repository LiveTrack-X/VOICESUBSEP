"""Non-destructive exports on one source's original time axis."""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
from fractions import Fraction
from functools import lru_cache
from typing import Any, Callable

from .media import DURATION_SCAN_TIMEOUT, duration_from_progress, duration_probe_command, media_info
from .export_options import RESOLUTIONS, validate_ass
from . import vocal_enhancement
from .vst_host import VSTCancelled

FORMATS = {"mp4", "wav", "mp3", "m4a"}
SAMPLE_RATE = 48000
VIDEO_RATE = 30
Progress = Callable[[str, float], None]
Cancelled = Callable[[], bool]


class RenderCancelled(Exception):
    pass


def checkpoint(cancelled: Cancelled) -> None:
    if cancelled():
        raise RenderCancelled("Render was cancelled.")


def selected_frame_rate(info: dict, requested: str = "30") -> Fraction:
    if requested not in {"original", "30", "60"}:
        raise ValueError("Choose original, 30 or 60 fps.")
    if requested != "original":
        return Fraction(requested)
    try:
        rate = Fraction(str(info.get("frameRateFraction") or info.get("frameRate") or "0"))
    except (ValueError, ZeroDivisionError):
        rate = Fraction(0)
    if not 0 < rate <= 1000:
        raise ValueError("The source frame rate is unknown. Choose 30 or 60 fps.")
    return rate.limit_denominator(100000)


def effective_ranges(keep_ranges: list[dict], duration: float, format: str, video_rate=VIDEO_RATE) -> list[dict]:
    """Nearest grid, half-up; final boundary never extends beyond the source.

    MP4 uses the chosen CFR grid, including fractional rates. Audio-only exports use
    the 48 kHz sample grid. Returned ranges, not the requested floats, define
    both the render and subtitle mapping. Collapsed ranges are rejected.
    """
    if format not in FORMATS or not math.isfinite(duration) or duration <= 0:
        raise ValueError("Invalid output format or source duration.")
    if not isinstance(keep_ranges, list) or not 1 <= len(keep_ranges) <= 200:
        raise ValueError("Keep between 1 and 200 source ranges.")
    grid = float(video_rate) if format == "mp4" else SAMPLE_RATE
    if not math.isfinite(grid) or grid <= 0:
        raise ValueError("Invalid output frame rate.")
    maximum = math.floor(duration * grid + 1e-8)
    result, previous = [], 0.0
    for item in keep_ranges:
        if not isinstance(item, dict) or set(item) != {"start", "end"}:
            raise ValueError("Each range must contain only start and end.")
        start, end = item["start"], item["end"]
        if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v)
               for v in (start, end)):
            raise ValueError("Range times must be finite numbers.")
        if not 0 <= start < end <= duration or start < previous:
            raise ValueError("Ranges must be sorted, disjoint and within the source duration.")
        previous = end
        first = min(maximum, math.floor(start * grid + 0.5))
        last = min(maximum, math.floor(end * grid + 0.5))
        if first >= last:
            raise ValueError("A retained range is shorter than the output time grid. Widen the cut.")
        result.append({"start": first / grid, "end": last / grid})
    return result


def validate_request(info: dict, keep_ranges: list[dict], format: str, audio_track: int, frame_rate: str = "30") -> list[dict]:
    if isinstance(audio_track, bool) or not isinstance(audio_track, int) or audio_track not in {
        item["index"] for item in info.get("audioTracks", [])
    }:
        raise ValueError("Select an audio track that exists in this recording.")
    if format == "mp4" and not info.get("hasVideo"):
        raise ValueError("MP4 export requires a source video track. Choose an audio format.")
    rate = selected_frame_rate(info, frame_rate) if format == "mp4" else VIDEO_RATE
    return effective_ranges(keep_ranges, float(info["duration"]), format, rate)


def verify_ranges(ranges: list[dict], expected: list[dict] | None) -> None:
    if expected is not None and (len(ranges) != len(expected) or any(
            abs(a[key] - b[key]) > 1e-8 for a, b in zip(ranges, expected) for key in ("start", "end"))):
        raise ValueError("Output boundaries changed. Check the export settings again.")


@lru_cache(maxsize=4)
def _ass_filter(binary: str, modified: int) -> bool:
    # Cache only a successful probe. A busy machine can delay FFmpeg startup.
    result = subprocess.run([binary, "-hide_banner", "-filters"], capture_output=True, timeout=6,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), check=True)
    return any(line.split()[1:2] == [b"ass"] for line in result.stdout.splitlines())


def can_burn_subtitles() -> bool:
    binary = shutil.which("ffmpeg")
    try:
        return bool(binary and _ass_filter(binary, Path(binary).stat().st_mtime_ns))
    except (OSError, subprocess.SubprocessError):
        return False


def output_size(info: dict, resolution: str) -> tuple[int | None, int | None]:
    if resolution == "source":
        return tuple((int(info[k]) + 1) // 2 * 2 if info.get(k) else None for k in ("width", "height"))
    if resolution not in RESOLUTIONS:
        raise ValueError("Unsupported output resolution.")
    return RESOLUTIONS[resolution]


def _vocal_models(selected: str | None) -> list[str]:
    status = vocal_enhancement.vocal_enhancement_status()
    models = [status["model"]] if status["ready"] else []
    if selected is not None and selected not in models:
        raise ValueError("준비된 로컬 Demucs 모델을 선택하거나 보컬 강화를 꺼 주세요.")
    return models


def _vocal_bytes(duration: float) -> int:
    # Full timeline, stereo PCM16, both extracted input and enhanced output.
    return 2 * 4 * round(duration * SAMPLE_RATE)


def preflight(info: dict, request: dict, directory: Path, *, mix_bytes: int = 0) -> dict:
    """All UI export paths use the same frame and sample rounding as the worker."""
    fmt, rate = request["format"], request.get("frameRate", "30")
    ranges = validate_request(info, request["keepRanges"], fmt, request["audioTrack"], rate)
    verify_ranges(ranges, request.get("expectedKeepRanges"))
    duration = sum(item["end"] - item["start"] for item in ranges)
    width, height = output_size(info, request.get("resolution", "source")) if fmt == "mp4" else (None, None)
    fps = float(selected_frame_rate(info, rate)) if fmt == "mp4" else None
    # Peak scratch space includes PCM segments, temporary video, final file and mixer
    # intermediates. CRF data rates vary with content, so this is an estimate only.
    video_bps = 0
    if fps:
        video_bps = max(1_000_000, (width or 1920) * (height or 1080) * fps * .05)
    estimate = int(64 * 1024**2 + mix_bytes + duration * (SAMPLE_RATE * 8 + 2 * video_bps))
    vocals = {}
    if "vocalModel" in request:  # Only the original-track API supports separation.
        vocals["availableVocalModels"] = _vocal_models(request["vocalModel"])
        if request["vocalModel"] is not None:
            estimate += _vocal_bytes(info["duration"])
    free = shutil.disk_usage(directory).free
    warnings = []
    if estimate > free:
        warnings.append("Estimated temporary storage exceeds the free cache space.")
    if ranges != request["keepRanges"]:
        warnings.append("Cut boundaries were aligned to the output frame or sample grid.")
    return {**vocals, "keepRanges": ranges, "duration": duration, "width": width, "height": height,
            "frameRate": fps, "estimatedBytes": estimate, "freeBytes": free,
            "canBurnSubtitles": bool(fps and can_burn_subtitles()), "warnings": warnings}


def _run(command: list[str], cancelled: Cancelled, *, directory: Path,
         progress: Progress | None = None, duration: float = 0, timeout: float | None = None,
         cwd: Path | None = None) -> str:
    """File-backed pipes cannot deadlock or prevent cooperative cancellation."""
    checkpoint(cancelled)
    stdout_path, stderr_path = directory / "stdout.log", directory / "stderr.log"
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0)
    with stdout_path.open("w+b") as stdout, stderr_path.open("w+b") as stderr:
        process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr,
                                   creationflags=flags, shell=False, cwd=cwd)
        started, last_progress = time.monotonic(), 0.0
        try:
            with stdout_path.open("r", encoding="utf-8", errors="replace") as reader:
                while process.poll() is None:
                    checkpoint(cancelled)
                    if timeout is not None and time.monotonic() - started > timeout:
                        raise RuntimeError("Media inspection timed out.")
                    if progress and duration:
                        for line in reader:
                            if line.startswith("out_time_us="):
                                try:
                                    fraction = float(line.split("=", 1)[1]) / 1_000_000 / duration
                                except ValueError:
                                    continue
                                last_progress = max(last_progress, min(0.95, max(0.0, fraction) * 0.95))
                                progress("Encoding edited media", last_progress)
                    time.sleep(0.05)
            checkpoint(cancelled)
            if process.returncode:
                stderr.seek(0, os.SEEK_END)
                stderr.seek(max(0, stderr.tell() - 4000))
                detail = stderr.read().decode("utf-8", errors="replace").strip()
                raise RuntimeError("FFmpeg/FFprobe failed: " + detail)
            stdout.seek(0)
            return stdout.read().decode("utf-8", errors="replace")
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


def _probe(path: Path, cancelled: Cancelled, directory: Path) -> dict:
    binary = shutil.which("ffprobe")
    if not binary:
        raise RuntimeError("FFprobe is required to validate the export.")
    raw = _run([binary, "-v", "error", "-protocol_whitelist", "file,pipe", "-show_streams",
                "-show_format", "-of", "json", str(path)], cancelled, directory=directory, timeout=60)
    data = json.loads(raw)
    info = media_info(data, duration_fallback=lambda: duration_from_progress(
        _run(duration_probe_command(path), cancelled, directory=directory, timeout=DURATION_SCAN_TIMEOUT)))
    video = next((stream for stream in data.get("streams", []) if stream.get("index") == info["videoStream"]), {})
    count = str(video.get("nb_frames", ""))
    if count.isdigit():
        info["videoFrames"] = int(count)
    return info


def filter_graph(item: dict, format: str, audio_track: int, video_track: int, video_rate=VIDEO_RATE, *,
                 resolution="source", subtitle_offset_frames: int | None = None, fade_in_ms=0, fade_out_ms=0,
                 vocal_input=False) -> str:
    """One segment at a time: no split branches can retain hours of frames.

    The input retains its common source timestamps. first_pts fills any delay
    or gap from the cut boundary BEFORE resetting this segment to zero.
    """
    start, end = item["start"], item["end"]
    first_sample, last_sample = round(start * SAMPLE_RATE), round(end * SAMPLE_RATE)
    samples = last_sample - first_sample
    stream = "1:0" if vocal_input else f"0:{audio_track}"
    audio = (f"[{stream}]aresample={SAMPLE_RATE}:async=1:first_pts={first_sample},"
             f"aformat=sample_fmts=fltp:channel_layouts=stereo,apad,"
             f"atrim=end_sample={samples},asetpts=PTS-STARTPTS")
    for edge, ms in (("in", fade_in_ms), ("out", fade_out_ms)):
        length = min(samples // 2, round(ms * SAMPLE_RATE / 1000))
        if length:
            audio += f",afade=t={edge}:ss={0 if edge == 'in' else samples - length}:ns={length}"
    parts = [audio + "[audio]"]
    if format == "mp4":
        frames = round(end * video_rate) - round(start * video_rate)
        video = (f"[0:{video_track}]tpad=stop_mode=clone:stop_duration={end:.9f},"
                 f"fps={video_rate}:start_time={start:.9f}:round=near,"
                 f"trim=end_frame={frames},setpts=PTS-STARTPTS,")
        if resolution == "source":
            video += "scale=ceil(iw/2)*2:ceil(ih/2)*2"
        else:
            width, height = output_size({}, resolution)
            video += (f"scale=w='max(2,trunc(min({width},{height}*dar)/2)*2)':"
                      f"h='max(2,trunc(min({height},{width}/dar)/2)*2)',setsar=1,"
                      f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:black")
        if subtitle_offset_frames is not None:
            # The fps filter emits a frame-based time base. libass must see the
            # concatenated clock, not the time since this segment began.
            video += f",setpts=PTS+{subtitle_offset_frames},ass=filename=captions.ass,setpts=PTS-STARTPTS"
        parts.append(video + ",format=yuv420p[video]")
    return ";\n".join(parts)


_ENCODERS = {
    "libx264": ["-preset", "veryfast", "-crf", "20", "-threads:v", "2"],
    "h264_nvenc": ["-preset", "p4", "-cq", "20", "-b:v", "0"],
    "h264_qsv": ["-global_quality", "20"],
    "h264_amf": ["-quality", "balanced", "-rc", "cqp", "-qp_i", "20", "-qp_p", "22"],
}


def _hardware_encoder(cancelled: Cancelled, parent: Path) -> str | None:
    binary = shutil.which("ffmpeg")
    if not binary:
        return None
    # A listed encoder can be unusable with the installed driver. Exercise an
    # actual frame without reading the user's recording or opening a network.
    with tempfile.TemporaryDirectory(prefix=".encoder-", dir=parent) as directory:
        for codec in ("h264_nvenc", "h264_qsv", "h264_amf"):
            try:
                _run([binary, "-hide_banner", "-loglevel", "error", "-nostdin",
                      "-f", "lavfi", "-i", "color=s=320x240:r=30:d=0.1", "-frames:v", "1",
                      "-c:v", codec, *_ENCODERS[codec], "-f", "null", "-"],
                     cancelled, directory=Path(directory), timeout=6)
                return codec
            except RuntimeError:
                continue
    return None


def _prepare_vocals(source: Path, directory: Path, duration: float, audio_track: int,
                    progress: Progress, cancelled: Cancelled) -> Path:
    binary = shutil.which("ffmpeg")
    if not binary:
        raise RuntimeError("FFmpeg is required for media export.")
    if shutil.disk_usage(directory).free < _vocal_bytes(duration):
        raise ValueError("보컬 강화에 필요한 임시 공간이 부족합니다.")
    # Use the same zero-based source clock as filter_graph. Fill delayed and
    # short tracks with silence before separation, never reset to the first voice.
    full, vocals = directory / "full.wav", directory / "vocals.wav"
    frames = round(duration * SAMPLE_RATE)
    progress("Demucs 원본 트랙 준비 중", .01)
    _run([binary, "-hide_banner", "-loglevel", "error", "-nostdin", "-threads", "2",
          "-copyts", "-start_at_zero", "-protocol_whitelist", "file,pipe", "-i", str(source),
          "-map", f"0:{audio_track}", "-vn", "-sn", "-dn", "-filter_threads", "1",
          "-af", f"aresample={SAMPLE_RATE}:async=1:first_pts=0,apad,atrim=end_sample={frames}",
          "-ac", "2", "-ar", str(SAMPLE_RATE), "-c:a", "pcm_s16le", "-rf64", "auto",
          "-map_metadata", "-1", "-progress", "pipe:1", "-nostats", str(full)],
         cancelled, directory=directory, duration=duration,
         progress=lambda _stage, fraction: progress("Demucs 원본 트랙 준비 중", .01 + .04 * fraction))
    try:
        info = vocal_enhancement.enhance_vocals(
            full, vocals, cancelled=cancelled,
            progress=lambda stage, fraction: progress(stage, .05 + .55 * fraction))
    except VSTCancelled as exc:
        raise RenderCancelled("Demucs 보컬 강화를 중지했습니다.") from exc
    checkpoint(cancelled)
    if info["outputFrames"] != frames:
        raise RuntimeError("Demucs 처리 후 트랙 길이가 원본과 일치하지 않습니다.")
    full.unlink()
    return vocals


def render_media(source: Path, destination: Path, *, keep_ranges: list[dict], format: str,
                 audio_track: int, progress: Progress, cancelled: Cancelled,
                 probe: Callable[[Path], dict] | None = None, frame_rate: str = "30",
                 resolution: str = "source", encoder: str = "cpu", subtitle_ass: str | None = None,
                 normalize_audio: bool = False, cut_fade_ms: int = 0,
                 expected_ranges: list[dict] | None = None, vocal_model: str | None = None) -> dict[str, Any]:
    if encoder not in {"auto", "cpu"} or type(cut_fade_ms) is not int or not 0 <= cut_fade_ms <= 100:
        raise ValueError("Invalid output encoder or fade setting.")
    if subtitle_ass is not None:
        validate_ass(subtitle_ass)
        if format != "mp4" or not can_burn_subtitles():
            raise ValueError("MP4 subtitles require an FFmpeg build with the ASS filter.")
    checkpoint(cancelled)
    destination.parent.mkdir(parents=True, exist_ok=True)
    options = dict(keep_ranges=keep_ranges, format=format, audio_track=audio_track, cancelled=cancelled,
                   probe=probe, frame_rate=frame_rate, resolution=resolution, subtitle_ass=subtitle_ass,
                   normalize_audio=normalize_audio, cut_fade_ms=cut_fade_ms, expected_ranges=expected_ranges)
    hardware = encoder == "auto" and format == "mp4"
    if vocal_model is None:
        return _encode(source, destination, hardware, progress, **options)

    # Separate once, outside the encoder retry loop. No model preparation or
    # download is performed by the renderer, even if a queued model disappeared.
    _vocal_models(vocal_model)
    with tempfile.TemporaryDirectory(prefix=".vocals-", dir=destination.parent) as temporary:
        directory = Path(temporary)
        info = probe(source) if probe else _probe(source, cancelled, directory)
        verify_ranges(validate_request(info, keep_ranges, format, audio_track, frame_rate), expected_ranges)
        path = _prepare_vocals(source, directory, info["duration"], audio_track, progress, cancelled)
        result = _encode(source, destination, hardware, lambda stage, f: progress(stage, .6 + .4 * f),
                         vocal_path=path.resolve(), **options)
        result["vocalModel"] = vocal_model
        return result


def _encode(source: Path, destination: Path, hardware: bool, progress: Progress, **options):
    cancelled = options["cancelled"]
    codec = _hardware_encoder(cancelled, destination.parent) if hardware else None
    if codec:
        try:
            return _render_once(source, destination, codec=codec, progress=progress, **options)
        except RuntimeError:
            # Retry the entire export: never join segments from different codecs.
            checkpoint(cancelled)
            progress("Retrying with CPU encoding", .01)
    result = _render_once(source, destination, codec="libx264", progress=progress, **options)
    if hardware:
        result["warnings"].append("Hardware encoding was unavailable. CPU encoding was used.")
    return result


def _render_once(source: Path, destination: Path, *, keep_ranges, format, audio_track, progress, cancelled,
                 probe, frame_rate, resolution, codec, subtitle_ass, normalize_audio, cut_fade_ms, expected_ranges,
                 vocal_path: Path | None = None):
    source, destination = source.resolve(), destination.resolve()
    if source == destination or destination.exists() or destination.suffix != f".{format}":
        raise ValueError("The export must be a new file with the selected format; the source is never overwritten.")
    if not source.is_file():
        raise ValueError("Source media is missing.")
    binary = shutil.which("ffmpeg")
    if not binary:
        raise RuntimeError("FFmpeg is required for media export.")
    destination.parent.mkdir(parents=True, exist_ok=True)
    checkpoint(cancelled)
    with tempfile.TemporaryDirectory(prefix=".render-", dir=destination.parent) as temporary:
        directory = Path(temporary)
        inspect = probe or (lambda path: _probe(path, cancelled, directory))
        info = inspect(source)
        ranges = validate_request(info, keep_ranges, format, audio_track, frame_rate)
        verify_ranges(ranges, expected_ranges)
        if subtitle_ass is not None:
            (directory / "captions.ass").write_text(subtitle_ass, encoding="utf-8", newline="\n")
        video_rate = selected_frame_rate(info, frame_rate) if format == "mp4" else Fraction(VIDEO_RATE)
        duration = sum(item["end"] - item["start"] for item in ranges)
        if shutil.disk_usage(directory).free < SAMPLE_RATE * 4 * duration:
            raise ValueError("Not enough cache space for temporary audio. Free some space and try again.")
        warnings = []
        if ranges != keep_ranges:
            warnings.append("Cut boundaries were aligned to the output grid; use the returned keepRanges for subtitles.")
        if format == "mp4":
            warnings.append(f"Video is re-encoded at {float(video_rate):g} fps (constant rate); timestamp gaps are held frames and missing audio is silence.")
        if format in {"mp3", "m4a"}:
            warnings.append("Compressed audio may include codec padding; duration describes retained content, not container padding.")
        if vocal_path is not None:
            warnings.append("선택한 트랙에서 Demucs로 분리한 보컬만 48 kHz 스테레오로 내보냈습니다.")
        else:
            warnings.append("Only the selected source audio track is exported as 48 kHz stereo.")
        common = [binary, "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
                  "-threads", "2", "-filter_threads", "1", "-filter_complex_threads", "1"]
        playlist, elapsed, elapsed_frames = ["ffconcat version 1.0"], 0.0, 0
        for index, item in enumerate(ranges):
            checkpoint(cancelled)
            length = item["end"] - item["start"]
            graph = directory / "cut.txt"
            graph.write_text(filter_graph(
                item, format, audio_track, info.get("videoStream", 0) or 0, video_rate, resolution=resolution,
                vocal_input=vocal_path is not None,
                subtitle_offset_frames=elapsed_frames if subtitle_ass is not None else None,
                fade_in_ms=cut_fade_ms if index and item["start"] > ranges[index-1]["end"] else 0,
                fade_out_ms=cut_fade_ms if index+1 < len(ranges) and item["end"] < ranges[index+1]["start"] else 0,
            ), encoding="utf-8")
            segment = directory / f"segment-{index:03d}.{'nut' if format == 'mp4' else 'wav'}"
            # Seek with preroll, retaining the source's timestamp origin. The
            # exact sample/frame cuts happen in filters, never by keyframe copy.
            seek = max(0.0, item["start"] - 1.0)
            command = common + ["-ss", f"{seek:.9f}", "-noaccurate_seek", "-copyts", "-start_at_zero",
                      "-protocol_whitelist", "file,pipe", "-i", str(source)]
            if vocal_path is not None:
                command += ["-ss", f"{seek:.9f}", "-noaccurate_seek", "-protocol_whitelist", "file,pipe",
                            "-i", str(vocal_path)]
            command += ["-filter_complex_script", str(graph)]
            if format == "mp4":
                command += ["-map", "[video]", "-c:v", codec, *_ENCODERS[codec], "-r", str(video_rate), "-pix_fmt", "yuv420p"]
            else:
                command += ["-vn"]
            command += ["-map", "[audio]", "-c:a", "pcm_s16le", "-ar", str(SAMPLE_RATE), "-ac", "2",
                        "-threads:a", "1"]
            if format != "mp4":
                command += ["-rf64", "auto"]
            command += ["-map_metadata", "-1", "-map_chapters", "-1",
                        "-progress", "pipe:1", "-nostats", str(segment)]
            def segment_progress(_stage, fraction):
                progress(f"Encoding retained range {index + 1}/{len(ranges)}", 0.8 * (elapsed + length * fraction) / duration)
            segment_progress("", 0)
            try:
                _run(command, cancelled, directory=directory, cwd=directory, progress=segment_progress, duration=length)
            except RuntimeError:
                if format != "mp4" or seek == 0:
                    raise
                # A container may seek past the last packet of a shorter video
                # stream while its audio continues. Retry that segment from the
                # beginning so tpad can hold the actual last decoded frame.
                command[command.index("-ss") + 1] = "0"
                _run(command, cancelled, directory=directory, cwd=directory, progress=segment_progress, duration=length)
            playlist.extend([f"file {segment.name}", f"duration {length:.9f}"])
            elapsed += length
            elapsed_frames += round(item["end"] * video_rate) - round(item["start"] * video_rate)
        manifest = directory / "segments.ffconcat"
        manifest.write_text("\n".join(playlist) + "\n", encoding="utf-8")
        partial = directory / f"edited.{format}"
        command = common + ["-protocol_whitelist", "file,pipe", "-f", "concat", "-safe", "1", "-i", str(manifest)]
        if format == "mp4":
            # Each temporary video was already exactly cut and re-encoded with
            # identical settings. Copying these does not approximate source cuts.
            timescale = video_rate.numerator * max(1, 1000 // video_rate.numerator)
            command += ["-map", "0:v:0", "-c:v", "copy", "-video_track_timescale", str(timescale)]
        else:
            command += ["-vn"]
        total_samples = sum(round(r["end"] * SAMPLE_RATE) - round(r["start"] * SAMPLE_RATE) for r in ranges)
        norm = "loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000," if normalize_audio else ""
        # loudnorm may flush a partial block with a timestamp on its next
        # 100 ms boundary. Re-clock after trimming so AAC packets remain
        # contiguous and the audio ends on the exact retained sample count.
        command += ["-map", "0:a:0", "-af", f"asetpts=N/SR/TB,{norm}apad,atrim=end_sample={total_samples},asetpts=N/SR/TB",
                    "-ar", str(SAMPLE_RATE), "-ac", "2", "-threads:a", "1"]
        command += {"wav": ["-c:a", "pcm_s16le", "-rf64", "auto"], "mp3": ["-c:a", "libmp3lame", "-b:a", "192k"],
                    "m4a": ["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"],
                    "mp4": ["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"]}[format]
        command += ["-map_metadata", "-1", "-map_chapters", "-1", "-progress", "pipe:1", "-nostats", str(partial)]
        progress("Joining retained ranges", 0.8)
        _run(command, cancelled, directory=directory,
             progress=lambda stage, fraction: progress("Joining retained ranges", 0.8 + 0.15 * fraction), duration=duration)
        checkpoint(cancelled)
        progress("Validating exported media", 0.97)
        output = inspect(partial)
        tolerance = 1 / SAMPLE_RATE + 1e-6 if format == "wav" else 0.08
        if not partial.is_file() or partial.stat().st_size == 0 or abs(output["duration"] - duration) > tolerance:
            raise RuntimeError("Export duration does not match the retained source ranges.")
        if format == "mp4" and not output.get("hasVideo"):
            raise RuntimeError("The exported MP4 has no video stream.")
        expected_frames = sum(round(r["end"] * video_rate) - round(r["start"] * video_rate) for r in ranges)
        if format == "mp4" and output.get("videoFrames", expected_frames) != expected_frames:
            raise RuntimeError("Export frame count does not match the retained source ranges.")
        if format == "mp4":
            width, height = output_size(info, resolution)
            if width and height and (output.get("width", width), output.get("height", height)) != (width, height):
                raise RuntimeError("Export dimensions do not match the requested resolution.")
        checkpoint(cancelled)
        if destination.exists():
            raise ValueError("An export already exists at the destination.")
        os.replace(partial, destination)
        return {"duration": duration, "keepRanges": ranges, "warnings": warnings,
                **({"frameRate": float(video_rate), "frameRateFraction": str(video_rate),
                    "width": width, "height": height, "encoder": codec} if format == "mp4" else {})}
