"""Actual output-clock coverage for the render and mix dialogs."""
from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import time

import pytest
from fastapi.testclient import TestClient

from voicesubsep import rendering, vocal_enhancement as demucs
from voicesubsep.app import create_app
from voicesubsep.export_options import ExportOptions, validate_ass
from voicesubsep.media import probe_media
from test_render_api import client_for, upload, request, renderer, wait
from test_rendering import ffmpeg, tone_file, samples, rms_at, frequency_at


ASS = r"""[Script Info]
Title: 한글 테스트
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
ScaledBorderAndShadow: yes
YCbCr Matrix: None
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Caption0,Arial,120,&H00FFFFFF,&H00FFFFFF,&H00000000,&HFF000000,0,0,0,0,100,100,0,0,1,0,0,5,60,60,40,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 1,0:00:00.58,0:00:00.89,Caption0,,0,0,0,,{\pos(960,540)\an5}{\1c&HFFFFFF&\t(0,1,\1c&H4AD5FF&)\t(290,291,\1c&HFFFFFF&)\t(0,80,\fscx114\fscy114)\t(80,290,\fscx100\fscy100)}OUTPUT{\1c&HFFFFFF&\fscx100\fscy100}
"""


def test_export_budget_matches_compact_project_size():
    project = {"schemaVersion": 2, "captions": [{"text": "자막"}], "notes": [], "data": ""}
    used = len(json.dumps(project, ensure_ascii=False, separators=(",", ":")).encode())
    project["data"] = "a" * (8 * 1024**2 - used)
    assert ExportOptions(projectSnapshot=project).projectSnapshot == project
    project["data"] += "a"
    with pytest.raises(ValueError, match="oversized"):
        ExportOptions(projectSnapshot=project)


def test_transient_filter_timeout_does_not_disable_subtitles_for_the_session(tmp_path, monkeypatch):
    binary = tmp_path / "ffmpeg"
    binary.touch()
    calls = []

    def probe(command, **kwargs):
        calls.append(command)
        if len(calls) == 1:
            raise subprocess.TimeoutExpired(command, kwargs["timeout"])
        return subprocess.CompletedProcess(command, 0, b" ... ass V->V Render subtitles")

    monkeypatch.setattr(rendering.shutil, "which", lambda name: str(binary))
    monkeypatch.setattr(rendering.subprocess, "run", probe)
    assert not rendering.can_burn_subtitles()
    assert rendering.can_burn_subtitles()
    assert rendering.can_burn_subtitles()
    assert len(calls) == 2


def test_preview_reuses_only_a_completed_matching_proxy_across_sessions(tmp_path):
    with client_for(tmp_path, renderer=renderer) as client:
        body = request(upload(client)["id"], previewProxy=True, resolution="720p", frameRate="original",
                       keepRanges=[{"start": 0, "end": 3}])
        first = client.post("/api/renders", json=body).json()["id"]
        assert wait(client, first)["status"] == "completed"
        assert client.post("/api/renders", json={**body, "projectName": "renamed"}).json()["id"] == first
        assert client.post("/api/renders", json={**body, "subtitleAss": ASS}).status_code == 422
        regular = client.post("/api/renders", json={**body, "previewProxy": False}).json()["id"]
        assert regular != first
        assert wait(client, regular)["status"] == "completed"
        assert client.delete(f"/api/history/render/{first}").status_code == 200
        rebuilt = client.post("/api/renders", json=body).json()["id"]
        assert rebuilt not in {regular, first}
        assert wait(client, rebuilt)["status"] == "completed"


@pytest.mark.parametrize("resolution,size", [
    ("720p", (1280, 720)), ("1080p", (1920, 1080)), ("2160p", (3840, 2160)), ("vertical", (1080, 1920)),
])
def test_check_returns_worker_grid_without_registering_job(tmp_path, resolution, size):
    with client_for(tmp_path, renderer=renderer) as client:
        media = upload(client)
        body = request(media["id"], frameRate="30", resolution=resolution, keepRanges=[
            {"start": 0, "end": 1.44}, {"start": 2.24, "end": 3}])
        response = client.post("/api/renders/preflight", json=body)
        assert response.status_code == 200, response.text
        plan = response.json()
        assert plan["keepRanges"] == [{"start": 0, "end": 43/30}, {"start": 67/30, "end": 3}]
        assert plan["duration"] == pytest.approx(2.2)
        assert plan["warnings"] and plan["freeBytes"] > 0 and plan["estimatedBytes"] > 0
        assert (plan["width"], plan["height"]) == size
        assert type(plan["canBurnSubtitles"]) is bool
        response = client.post("/api/renders", json={**body, "expectedKeepRanges": body["keepRanges"]})
        assert response.status_code == 422
        assert list((tmp_path / "data" / "renders").iterdir()) == []


@pytest.mark.parametrize("invalid", [
    {"subtitleAss": "[Fonts]\nfontname: bad.ttf"}, {"subtitleAss": "file:abc"},
    {"subtitleAss": ASS + "\n[Graphics]\n"}, {"subtitleAss": ASS + "\0"},
    {"subtitleAss": ASS.replace("OUTPUT", r"{\p1}m 100 100 l 100 200")}, {"subtitleAss": ASS, "format": "wav"},
    {"subtitleAss": ASS.replace("Arial", "../font.ttf")}, {"subtitleAss": ASS.replace("Arial", "https://host/font")},
    {"encoder": "libx264 -extra"}, {"resolution": "1920x1080"}, {"normalizeAudio": 1},
    {"cutFadeMs": 101}, {"cutFadeMs": -1}, {"cutFadeMs": True}, {"fontPath": "sample"},
])
def test_reject_invalid_controls_before_queueing(tmp_path, invalid):
    with client_for(tmp_path, renderer=renderer) as client:
        media = upload(client)
        body = request(media["id"], **invalid)
        assert client.post("/api/renders", json=body).status_code == 422
        assert not list((tmp_path / "data" / "renders").iterdir())


def test_literal_subtitle_text_is_not_a_filter_graph():
    validate_ass(ASS.replace("OUTPUT", r"한글\N\{literal\}, [v]; 'abcd': 55%"))
    validate_ass(ASS.replace("OUTPUT", r"Hello \{x\}\N안녕").replace("\n", "\r\n"))


def test_mixed_video_matches_project_snapshot_and_checks_grid(tmp_path):
    with client_for(tmp_path) as client:
        media = upload(client)
        body = {"tracks": [{"mediaId": media["id"], "sha256": media["sha256"], "audioTrack": 1,
                            "gainDb": 0, "offsetSeconds": 0}],
                "format": "mp4", "videoMediaId": media["id"], "timelineDuration": 3.,
                "keepRanges": [{"start": 0, "end": 1.44}, {"start": 2.24, "end": 3}]}
        plan = client.post("/api/audio-mixes/preflight", json=body).json()
        assert plan["keepRanges"][0]["end"] == 43/30
        assert "availableVocalModels" not in plan
        assert client.post("/api/audio-mixes", json={**body, "vocalModel": demucs.MODEL_ID}).status_code == 422
        assert client.post("/api/audio-mixes", json={**body, "expectedKeepRanges": body["keepRanges"]}).status_code == 422
        wrong = {"schemaVersion": 2, "notes": [], "captions": [],
                 "mediaIdentity": {"sha256": "0"*64, "bytes": media["bytes"]}}
        assert client.post("/api/audio-mixes", json={**body, "projectSnapshot": wrong}).status_code == 422
        assert client.get("/api/audio-mixes").json()["jobs"] == []


def test_vocal_export_requires_a_prepared_model_without_downloading(tmp_path, monkeypatch):
    monkeypatch.setattr(demucs, "urlopen", lambda *a, **kw: pytest.fail("network access"))
    ready = False
    monkeypatch.setattr(demucs, "vocal_enhancement_status", lambda: {"model": demucs.MODEL_ID, "ready": ready})
    received = []

    def actual(source, destination, **kwargs):
        received.append(kwargs.get("vocal_model"))
        return renderer(source, destination, **kwargs)

    with client_for(tmp_path, renderer=actual) as client:
        body = request(upload(client)["id"])
        url = "/api/renders"
        plan = client.post(url + "/preflight", json=body).json()
        assert plan["availableVocalModels"] == []
        enabled = {**body, "vocalModel": demucs.MODEL_ID}
        assert client.post(url, json=enabled).status_code == 422
        ready = True
        assert client.post(url, json={**body, "vocalModel": "untrusted.pt"}).status_code == 422
        enhanced = client.post(url + "/preflight", json=enabled).json()
        assert enhanced["availableVocalModels"] == [demucs.MODEL_ID]
        assert enhanced["estimatedBytes"] - plan["estimatedBytes"] == 3 * 48000 * 8
        for item in (body, enabled):
            job = client.post(url, json=item).json()["id"]
            assert wait(client, job)["status"] == "completed"
        assert received == [None, demucs.MODEL_ID]


@pytest.mark.parametrize("fmt", ["wav", "mp4"])
def test_separate_full_track_once_then_cut_on_source_clock(tmp_path, monkeypatch, fmt):
    monkeypatch.setattr(demucs, "vocal_enhancement_status", lambda: {"model": demucs.MODEL_ID, "ready": True})
    tone, source, result = tmp_path / "tone.wav", tmp_path / "source.mkv", tmp_path / f"result.{fmt}"
    tone_file(tone, [170, 280])
    ffmpeg("-f", "lavfi", "-i", "color=red:s=64x48:r=30:d=3", "-itsoffset", "0.5",
           "-i", tone, "-map", "0:v", "-map", "1:a", "-c:v", "ffv1", "-threads:v", "2", "-c:a", "copy", source)
    calls = []

    def separate(full, vocals, **kwargs):
        calls.append(full)
        track = samples(full)
        assert len(track) == 3 * 48000
        assert rms_at(track, .1, .4) < 1 and rms_at(track, 2.6, 2.9) < 1
        assert frequency_at(track, .8) == pytest.approx(170, abs=8)
        # Different tones prove the final mux uses the enhanced samples.
        tone_file(vocals, [330, 550, 770])
        return {"outputFrames": len(track)}

    monkeypatch.setattr(demucs, "enhance_vocals", separate)
    ranges = [{"start": .1, "end": .6}, {"start": 2.3, "end": 2.8}]
    data = rendering.render_media(source, result, keep_ranges=ranges, format=fmt, audio_track=1,
                                  vocal_model=demucs.MODEL_ID, progress=lambda *_: None, cancelled=lambda: False)
    assert len(calls) == 1 and not calls[0].parent.exists()
    assert data["vocalModel"] == demucs.MODEL_ID and data["duration"] == pytest.approx(1)
    output = samples(result)
    assert frequency_at(output, .1) == pytest.approx(330, abs=8)
    assert frequency_at(output, .6) == pytest.approx(770, abs=8)


def test_vocal_cancellation_cleans_scratch_and_never_encodes_original(tmp_path, monkeypatch):
    monkeypatch.setattr(demucs, "vocal_enhancement_status", lambda: {"model": demucs.MODEL_ID, "ready": True})
    source, result = tmp_path / "tone.wav", tmp_path / "edited.wav"
    tone_file(source, [660])

    def cancel(*args, **kwargs):
        raise rendering.VSTCancelled("cancelled")

    monkeypatch.setattr(demucs, "enhance_vocals", cancel)
    with pytest.raises(rendering.RenderCancelled):
        rendering.render_media(source, result, keep_ranges=[{"start": 0, "end": .5}], format="wav", audio_track=0,
                               vocal_model=demucs.MODEL_ID, progress=lambda *_: None, cancelled=lambda: False)
    assert list(tmp_path.iterdir()) == [source]


def test_subtitle_storage_is_private_and_worker_receives_settings(tmp_path, monkeypatch):
    monkeypatch.setattr(rendering, "can_burn_subtitles", lambda: True)
    received = {}

    def actual(source, destination, **kwargs):
        received.update(kwargs)
        return renderer(source, destination, **kwargs)

    with client_for(tmp_path, renderer=actual) as client:
        media = upload(client)
        snapshot = {"schemaVersion": 1, "captions": [], "notes": []}
        reply = client.post("/api/renders", json=request(media["id"], subtitleAss=ASS, normalizeAudio=True,
                            cutFadeMs=10, resolution="720p", projectSnapshot=snapshot))
        assert reply.status_code == 202, reply.text
        job = reply.json()["id"]
        done = wait(client, job)
        assert done["status"] == "completed" and "request" not in done
        assert done["result"]["requestedKeepRanges"][0]["start"] == .201
        assert received["subtitle_ass"] == ASS and received["normalize_audio"] and received["cut_fade_ms"] == 10
        assert received["resolution"] == "720p" and received["expected_ranges"][0]["start"] == .2
        assert "OUTPUT" not in (tmp_path / "data" / "renders" / job / "job.json").read_text(encoding="utf-8")
        assert client.get(f"/api/renders/{job}/snapshot").json()["project"] == snapshot


def test_auto_fallback_restarts_all_segments_and_honors_cancellation(tmp_path, monkeypatch):
    calls = []

    def render(_source, _dest, **options):
        calls.append(options["codec"])
        if options["codec"] != "libx264":
            raise RuntimeError("driver unavailable at full resolution")
        return {"warnings": []}

    monkeypatch.setattr(rendering, "_render_once", render)
    monkeypatch.setattr(rendering, "_hardware_encoder", lambda *_: "h264_nvenc")

    def run(cancelled):
        return rendering.render_media(tmp_path/"in.mp4", tmp_path/"out.mp4", keep_ranges=[{"start":0,"end":1}],
                                      format="mp4", audio_track=1, encoder="auto", cancelled=cancelled,
                                      progress=lambda *_: None)

    assert "CPU" in run(lambda: False)["warnings"][0]
    assert calls == ["h264_nvenc", "libx264"]
    calls.clear()
    with pytest.raises(rendering.RenderCancelled):
        run(lambda: bool(calls))
    assert calls == ["h264_nvenc"]


def test_fades_touch_only_internal_joins_without_shortening_audio(tmp_path):
    source, target = tmp_path/"source.wav", tmp_path/"result.wav"
    tone_file(source, [550, 660, 550])
    ranges = [{"start": 0, "end": 1}, {"start": 2, "end": 3}]
    rendering.render_media(source, target, keep_ranges=ranges, format="wav", audio_track=0,
                           cut_fade_ms=40, progress=lambda *_: None, cancelled=lambda: False)
    data = samples(target)
    assert len(data) == 96000
    # Compare to the same sine phase away from a cut. A mono/stereo conversion
    # may change absolute gain, but only the join should have a taper.
    assert rms_at(data, 0, .003) == pytest.approx(rms_at(data, .2, .203), rel=.001)
    assert rms_at(data, 1.997, 2) == pytest.approx(rms_at(data, 1.797, 1.8), rel=.001)
    assert rms_at(data, .997, 1.003) < .1 * rms_at(data, .797, .803)


@pytest.mark.parametrize("fmt", ["mp4", "m4a"])
def test_loudnorm_partial_block_does_not_extend_aac_timestamps(tmp_path, fmt):
    # At 5.32 s loudnorm flushes a partial 100 ms block. Incorrect output PTS
    # previously made the AAC track end at 5.40 s after the video had ended.
    source, result = tmp_path / "source.mkv", tmp_path / f"result.{fmt}"
    ffmpeg("-f", "lavfi", "-i", "color=black:s=64x48:r=25:d=5.8",
           "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=5.8",
           "-c:v", "ffv1", "-threads:v", "2", "-c:a", "pcm_s16le", source)
    ranges = [{"start": 0., "end": .96}, {"start": 1.44, "end": 5.8}]
    data = rendering.render_media(source, result, keep_ranges=ranges, format=fmt, audio_track=1,
                                  frame_rate="original", normalize_audio=True, cut_fade_ms=8,
                                  progress=lambda *_: None, cancelled=lambda: False)
    assert data["duration"] == pytest.approx(5.32)
    details = json.loads(subprocess.check_output([
        shutil.which("ffprobe"), "-v", "error", "-show_entries",
        "stream=codec_type,nb_frames,duration,start_time", "-of", "json", str(result),
    ], timeout=20, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)))
    streams = {s["codec_type"]: s for s in details["streams"]}
    assert float(streams["audio"]["start_time"]) == 0
    assert float(streams["audio"]["duration"]) == pytest.approx(5.32, abs=.001)
    if fmt == "mp4":
        assert int(streams["video"]["nb_frames"]) == 133
        assert float(streams["video"]["duration"]) == pytest.approx(5.32, abs=.001)


def test_worker_rejects_changed_frame_mapping(tmp_path):
    source, target = tmp_path/"source.wav", tmp_path/"result.wav"
    tone_file(source, [550, 660])
    with pytest.raises(ValueError, match="boundaries changed"):
        rendering.render_media(source, target, keep_ranges=[{"start": 0, "end": .5}], format="wav", audio_track=0,
                               expected_ranges=[{"start": 0, "end": 1}], progress=lambda *_: None, cancelled=lambda: False)
    assert not target.exists()


@pytest.mark.parametrize("endpoint", ["renders", "audio-mixes"])
def test_real_mp4_second_segment_uses_concatenated_ass_clock(tmp_path, endpoint):
    if not rendering.can_burn_subtitles():
        pytest.skip("FFmpeg with libass is required for actual burned subtitles")
    source = tmp_path/"한글 프로젝트's sample.mp4"
    ffmpeg("-f", "lavfi", "-i", "color=black:s=320x180:r=30:d=3", "-f", "lavfi", "-i",
           "sine=frequency=300:duration=3", "-c:v", "libx264", "-threads:v", "2", "-c:a", "aac", source)
    data = tmp_path/"data"
    url = "/api/" + endpoint
    with TestClient(create_app(data_dir=data), base_url="http://127.0.0.1:8787") as client:
        media = client.post("/api/media", files={"file": (source.name, source.read_bytes(), "video/mp4")}).json()
        snapshot = {"schemaVersion": 2, "captions": [], "notes": [],
                    "mediaIdentity": {"sha256": hashlib.sha256(source.read_bytes()).hexdigest(), "bytes": source.stat().st_size}}
        body = {"format": "mp4", "keepRanges": [{"start": 0, "end": .5}, {"start": 2, "end": 2.5}],
                "normalizeAudio": True, "cutFadeMs": 8, "frameRate": "original", "resolution": "720p"}
        if endpoint == "renders":
            body.update(mediaId=media["id"], audioTrack=1)
        else:
            body.update(videoMediaId=media["id"], timelineDuration=3., tracks=[{
                "audioTrack": 1, "mediaId": media["id"], "sha256": media["sha256"], "gainDb": -3., "offsetSeconds": 0}])
        response = client.post(url + "/preflight", json=body)
        assert response.status_code == 200, response.text
        check = response.json()
        assert check["canBurnSubtitles"] and check["duration"] == 1.0
        created = client.post(url, headers={"X-Render-Subtitles": "ass"},
                              json={**body, "projectSnapshot": snapshot, "subtitleAss": ASS,
                                    "expectedKeepRanges": check["keepRanges"]})
        assert created.status_code in (200, 202), created.text
        path = url + "/" + created.json()["id"]
        end = time.monotonic() + 60
        while time.monotonic() < end:
            job = client.get(path).json()
            if job["status"] in {"completed", "failed", "cancelled"}:
                break
            time.sleep(.05)
        assert job["status"] == "completed", job
        assert "OUTPUT" not in str(job)
        result = job["result"]
        assert result["keepRanges"] == check["keepRanges"]
        assert result["encoder"] == "libx264"
        target = tmp_path/"out.mp4"
        target.write_bytes(client.get(result["url"]).content)
        info = probe_media(target)
        assert (info["width"], info["height"]) == (1280, 720)
        assert info["duration"] == pytest.approx(1, abs=.06)

        def brightest(second):
            return max(ffmpeg("-ss", str(second), "-i", target, "-frames:v", "1", "-vf",
                              "format=gray", "-f", "rawvideo", "pipe:1"))

        assert brightest(.2) < 40 and brightest(.7) > 130 and brightest(.94) < 40
    with TestClient(create_app(data_dir=data), base_url="http://127.0.0.1:8787") as client:
        assert client.get(path + "/snapshot").json()["project"] == snapshot
        assert client.get(path).json()["status"] == "completed"
