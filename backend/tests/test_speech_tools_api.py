from __future__ import annotations

import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from voicesubsep.app import create_app
from voicesubsep.inference import AnalysisCancelled


def client_for(app):
    return TestClient(app, base_url="http://127.0.0.1:8787")


def probe(_path):
    return {"duration": 30.0, "audioTracks": [{"index": 1, "label": "Audio", "channels": 1}]}


def source(client):
    response = client.post("/api/media", files={"file": ("voices.wav", b"test-audio", "audio/wav")})
    assert response.status_code == 201
    media = response.json()
    return {"mediaId": media["id"], "sourceIdentity": {"sha256": media["sha256"], "bytes": media["bytes"]}, "audioTrack": 1}


def wait(client, identity):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        record = client.get(f"/api/speech-tools/jobs/{identity}").json()
        if record["status"] in {"completed", "failed", "cancelled"}:
            return record
        time.sleep(.01)
    pytest.fail(f"Tool did not finish: {record}")


def test_candidate_result_bound_to_original_audio_and_allowlisted_outputs(tmp_path):
    seen = {}

    def runner(path, *, kind, output_dir, progress, cancelled, **options):
        seen.update(options, kind=kind)
        assert path.read_bytes() == b"test-audio"
        Path(output_dir, "original.wav").write_bytes(b"RIFF-original")
        Path(output_dir, "stream-1.wav").write_bytes(b"RIFF-separated")
        return {"originalFile": "original.wav", "start": 2., "end": 5., "streams": [
            {"index": 0, "audioFile": "stream-1.wav", "captions": []}], "warnings": []}

    with client_for(create_app(data_dir=tmp_path, probe=probe, speech_tool_runner=runner)) as client:
        payload = {**source(client), "kind": "overlap-recovery", "start": 2., "end": 5., "vocabulary": ["용어"]}
        response = client.post("/api/speech-tools/jobs", json=payload)
        assert response.status_code == 202, response.text
        identity = response.json()["id"]
        done = wait(client, identity)
        assert done["status"] == "completed", done
        assert done["result"]["mediaId"] == payload["mediaId"]
        assert done["result"]["sourceIdentity"] == payload["sourceIdentity"]
        assert seen["vocabulary"] == ["용어"]
        assert "output_dir" not in done and "request" not in done
        audio = done["result"]["streams"][0]["audioUrl"]
        assert client.get(audio).content == b"RIFF-separated"
        assert client.get(f"/api/speech-tools/jobs/{identity}/audio/not-allowed.wav").status_code == 404
        assert client.delete(f"/api/speech-tools/jobs/{identity}").status_code == 200
        assert client.get(audio).status_code == 404


@pytest.mark.parametrize("changes", [
    {"start": float("inf")}, {"start": 0., "end": 21.}, {"start": 29., "end": 32.},
    {"audioTrack": 0}, {"sourceIdentity": {"sha256": "0" * 64, "bytes": 10}},
    {"whisperModel": "arbitrary-path"}, {"vocabulary": ["bad\nterm"]},
])
def test_invalid_or_mismatched_request_never_runs(tmp_path, changes):
    calls = []
    with client_for(create_app(data_dir=tmp_path, probe=probe, speech_tool_runner=lambda *a, **k: calls.append(1))) as client:
        payload = {**source(client), "kind": "overlap-recovery", "start": 2., "end": 5., **changes}
        # JSON encoders correctly reject Infinity; send the nonstandard wire form to test server validation.
        if changes.get("start") == float("inf"):
            import json
            response = client.post("/api/speech-tools/jobs", content=json.dumps(payload), headers={"Content-Type": "application/json"})
        else:
            response = client.post("/api/speech-tools/jobs", json=payload)
        assert response.status_code in {409, 422}, response.text
        assert calls == []


def test_tools_and_regular_analysis_exclude_each_other_and_cache_is_leased(tmp_path):
    started, finish = threading.Event(), threading.Event()

    def runner(_path, *, cancelled, **_options):
        started.set()
        while not finish.wait(.01):
            if cancelled():
                raise AnalysisCancelled()
        return {"candidates": [], "warnings": []}

    with client_for(create_app(data_dir=tmp_path, probe=probe, speech_tool_runner=runner,
                               analyzer=lambda *_a, **_k: {"captions": [], "speakers": [], "duration": 30., "warnings": []})) as client:
        media = source(client)
        payload = {**media, "kind": "voice-match", "references": [
            {"id": "r1", "speakerId": "a", "start": 0., "end": 3.},
            {"id": "r2", "speakerId": "b", "start": 4., "end": 7.}],
            "targets": [{"captionId": "c1", "start": 8., "end": 10.}]}
        identity = client.post("/api/speech-tools/jobs", json=payload).json()["id"]
        assert started.wait(2)
        assert client.post("/api/jobs", json={"mediaId": media["mediaId"], "mode": "standard", "speakerCount": 2,
            "audioTrack": 1, "whisperModel": "tiny", "language": "ko", "device": "cpu", "diarization": False}).status_code == 409
        assert client.post("/api/live/sessions", json={"device": "cpu"}).status_code == 409
        assert client.delete(f"/api/media/{media['mediaId']}").status_code == 409
        assert client.post(f"/api/speech-tools/jobs/{identity}/cancel").status_code == 200
        assert wait(client, identity)["status"] == "cancelled"
        finish.set()


def test_shutdown_cancels_owned_tool_and_drops_partial_output(tmp_path):
    started = threading.Event()

    def runner(_path, *, output_dir, cancelled, **_options):
        Path(output_dir, "stream-1.wav").write_bytes(b"partial")
        started.set()
        while not cancelled():
            time.sleep(.01)
        raise AnalysisCancelled()

    app = create_app(data_dir=tmp_path, probe=probe, speech_tool_runner=runner)
    with client_for(app) as client:
        payload = {**source(client), "kind": "overlap-recovery", "start": 2., "end": 5.}
        client.post("/api/speech-tools/jobs", json=payload)
        assert started.wait(2)
    assert not list((tmp_path / "speech-tools").glob("*/stream-1.wav"))


def test_cancelled_queued_result_can_be_discarded_without_killing_worker(tmp_path):
    from voicesubsep.speech_tools import SpeechToolsManager
    from voicesubsep.speech_tools_api import SpeechToolRequest
    from voicesubsep.storage import Storage
    entered, release = threading.Event(), threading.Event()
    calls = []

    def runner(*_args, **_kwargs):
        calls.append(1)
        if len(calls) == 1:
            entered.set()
            release.wait(3)
        return {"ready": True}

    storage = Storage(tmp_path)
    storage.initialize()
    manager = SpeechToolsManager(storage, runner)
    manager.start()
    payload = SpeechToolRequest(kind="prepare-voice").model_dump()
    try:
        first = manager.submit(payload)
        assert entered.wait(2)
        second = manager.submit(payload)
        manager.cancel(second)
        manager.discard(second)
        release.set()
        deadline = time.monotonic() + 3
        while manager.get(first)["status"] != "completed" and time.monotonic() < deadline:
            time.sleep(.01)
        third = manager.submit(payload)
        while manager.get(third)["status"] not in {"completed", "failed"} and time.monotonic() < deadline:
            time.sleep(.01)
        assert manager.get(third)["status"] == "completed"
    finally:
        release.set()
        manager.stop()


def test_containment_failure_keeps_source_lease_and_output_even_during_shutdown(tmp_path):
    from voicesubsep.analysis_process import AnalysisWorkerCleanupError
    from voicesubsep.speech_tools import SpeechToolsManager
    from voicesubsep.speech_tools_api import SpeechToolRequest
    from voicesubsep.storage import Storage

    def failed(*_args, output_dir, **_kwargs):
        Path(output_dir, "stream-1.wav").write_bytes(b"still-owned")
        raise AnalysisWorkerCleanupError("owned worker could not exit")

    storage = Storage(tmp_path)
    storage.initialize()
    manager = SpeechToolsManager(storage, failed)
    manager.start()
    payload = SpeechToolRequest(kind="prepare-voice").model_dump()
    identity = manager.submit(payload)
    deadline = time.monotonic() + 3
    while manager.get(identity)["status"] != "failed" and time.monotonic() < deadline:
        time.sleep(.01)
    with pytest.raises(PermissionError):
        manager.discard(identity)
    manager.stop()
    assert (tmp_path / "speech-tools" / identity / "stream-1.wav").is_file()


def test_completed_audio_file_lock_does_not_interrupt_shutdown(tmp_path, monkeypatch):
    from voicesubsep import speech_tools
    from voicesubsep.speech_tools import SpeechToolsManager
    from voicesubsep.speech_tools_api import SpeechToolRequest
    from voicesubsep.storage import Storage
    storage = Storage(tmp_path)
    storage.initialize()
    manager = SpeechToolsManager(storage, lambda *_a, **_k: {"ready": True})
    manager.start()
    identity = manager.submit(SpeechToolRequest(kind="prepare-voice").model_dump())
    deadline = time.monotonic() + 3
    while manager.get(identity)["status"] != "completed" and time.monotonic() < deadline:
        time.sleep(.01)
    monkeypatch.setattr(speech_tools.shutil, "rmtree", lambda *_a, **_k: (_ for _ in ()).throw(PermissionError("open audio")))
    manager.stop()
    assert not manager._thread.is_alive()


def test_tool_stop_exception_still_releases_regular_worker_storage(tmp_path, monkeypatch):
    app = create_app(data_dir=tmp_path)
    original = app.state.speech_tools.stop

    def failed_stop():
        original()
        raise OSError("unexpected stop error")

    monkeypatch.setattr(app.state.speech_tools, "stop", failed_stop)
    with pytest.raises(OSError):
        with client_for(app):
            pass
    assert app.state.storage._lock_file is None
    assert not app.state.jobs._thread.is_alive()


def test_actual_contained_worker_previews_selected_source_clock(tmp_path):
    import io
    import shutil
    import wave
    if not shutil.which("ffmpeg"):
        pytest.skip("FFmpeg required for an actual contained preview.")
    output = io.BytesIO()
    with wave.open(output, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(16000)
        audio.writeframes(b"\x01\x00" * 64000)
    with client_for(create_app(data_dir=tmp_path)) as client:
        media = client.post("/api/media", files={"file": ("source.wav", output.getvalue(), "audio/wav")}).json()
        payload = {"kind": "voice-preview", "mediaId": media["id"], "sourceIdentity": {"sha256": media["sha256"], "bytes": media["bytes"]},
                   "audioTrack": media["audioTracks"][0]["index"], "start": .5, "end": 2.5}
        response = client.post("/api/speech-tools/jobs", json=payload)
        assert response.status_code == 202, response.text
        record = wait(client, response.json()["id"])
        assert record["status"] == "completed", record
        assert record["result"]["start"] == .5
        with wave.open(io.BytesIO(client.get(record["result"]["originalUrl"]).content)) as audio:
            assert audio.getnframes() == 16000
            assert audio.getframerate() == 8000


@pytest.mark.parametrize("engine", ["whisper", "cohere"])
def test_word_retranscription_only_receives_selected_samples(tmp_path, monkeypatch, engine):
    import io
    import shutil
    import wave
    from voicesubsep import word_retranscribe as module
    from voicesubsep.speech_tools import run_speech_tool

    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        pytest.skip("FFmpeg and FFprobe required for selected source samples.")
    output = io.BytesIO()
    samples = b"\x41\x00" * 16000
    with wave.open(output, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(16000)
        audio.writeframes(b"\x19\x00" * 8000 + samples + b"\x72\x00" * 8000)

    def local_model(path, **options):
        with wave.open(str(path), "rb") as audio:
            assert (audio.getnframes(), audio.getframerate()) == (16000, 16000)
            assert audio.readframes(16000) == samples
        assert options["language"] == "ko"
        records = [{"words": [{"text": " 원본", "start": 0, "end": .3},
                              {"text": " 구간", "start": .4, "end": 1.01, "probability": .8}]}]
        if engine == "cohere":
            assert options["model"] == "nano" and options["device"] == "cpu"
            return records
        assert options["vocabulary"] == ["용어"] and options["model_path"] == tmp_path / "small"
        return records, []

    monkeypatch.setattr(module, "_resolve_local_whisper", lambda name: tmp_path / name)
    monkeypatch.setattr(module, "_transcribe_candidate", local_model)
    monkeypatch.setattr(module.cohere_local, "require_model", lambda name: None)
    monkeypatch.setattr(module.cohere_local, "transcribe", local_model)
    with client_for(create_app(data_dir=tmp_path, speech_tool_runner=run_speech_tool)) as client:
        media = client.post("/api/media", files={"file": ("input.wav", output.getvalue(), "audio/wav")}).json()
        payload = {"kind": "word-retranscribe", "mediaId": media["id"], "audioTrack": 0,
                   "sourceIdentity": {"sha256": media["sha256"], "bytes": media["bytes"]},
                   "localAsrEngine": engine, "start": .5, "end": 1.5, "language": "ko"}
        if engine == "whisper":
            payload["vocabulary"] = ["용어"]
        reply = client.post("/api/speech-tools/jobs", json=payload)
        assert reply.status_code == 202, reply.text
        job = wait(client, reply.json()["id"])
        assert job["status"] == "completed", job
        result = job["result"]
        assert result["sourceIdentity"] == payload["sourceIdentity"]
        assert result["model"] == ("whisper-small" if engine == "whisper" else "cohere-nano")
        assert result["words"] == [{"text": " 원본", "start": .5, "end": .8},
                                   {"text": " 구간", "start": .9, "end": 1.5, "probability": .8}]
        with wave.open(io.BytesIO(client.get(result["originalUrl"]).content)) as preview:
            assert preview.readframes(20000) == samples


def test_word_retranscription_bounds_and_local_only_models(tmp_path, monkeypatch):
    from voicesubsep import word_retranscribe as module

    def cached(name):
        if name != "small":
            raise RuntimeError("absent")
        return tmp_path / name

    monkeypatch.setattr(module, "_resolve_local_whisper", cached)
    monkeypatch.setattr(module.cohere_local, "status", lambda: (True, {"nano": True, "full": False}, None))
    calls = []
    with client_for(create_app(data_dir=tmp_path, probe=probe, speech_tool_runner=lambda *a, **k: calls.append(1))) as client:
        assert client.get("/api/speech-tools/retranscription-models").json() == ["whisper-small", "cohere-nano"]
        payload = {**source(client), "kind": "word-retranscribe", "start": 2., "end": 3.}
        for invalid in [
            {"end": 2.09}, {"end": 32.1}, {"start": None}, {"start": -1}, {"end": 31.},
            {"localAsrEngine": "cloud"}, {"cohereModel": "path"}, {"asrProvider": "cohere"},
            {"localAsrEngine": "cohere", "language": "zz"}, {"localAsrEngine": "cohere", "vocabulary": ["hint"]},
            {"audioTrack": 0}, {"sourceIdentity": {"sha256": "0" * 64, "bytes": 1}},
            {"targets": [{"captionId": "1", "start": .1, "end": 1.}]},
        ]:
            response = client.post("/api/speech-tools/jobs", json={**payload, **invalid})
            assert response.status_code in {409, 422}, (invalid, response.text)
        assert not calls


def test_word_retranscription_rejects_unusable_words_and_honors_cancellation(tmp_path):
    from voicesubsep.word_retranscribe import _source_words, retranscribe, validate_interval

    validate_interval(1.2, 1.3)
    validate_interval(120, 150)
    with pytest.raises(ValueError):
        validate_interval(120, 150.001)
    word = {"start": .1, "end": .6, "text": "단어"}
    for records in [[], [{"text": "시간 없음"}], [{"words": [word, word]}],
                    [{"words": [{**word, "text": ",,,,,,"}]}], [{"words": [{**word, "start": float("nan")}]}],
                    [{"words": [{**word, "end": .1}]}], [{"words": [{**word, "start": 2., "end": 3.}]}]]:
        with pytest.raises(ValueError):
            _source_words(records, 7., 8.)
    with pytest.raises(AnalysisCancelled):
        retranscribe(tmp_path / "original.wav", audio_track=0, start=0., end=1., engine="cohere",
                     whisper_model="small", cohere_model="nano", language="ko", vocabulary=[], output_dir=tmp_path,
                     progress=lambda *_: None, cancelled=lambda: True)


def test_overlap_recovery_accepts_only_disjoint_confirmed_references(tmp_path):
    seen = []
    def runner(path, **options):
        seen.extend(options["references"])
        return {}
    with client_for(create_app(data_dir=tmp_path, probe=probe, speech_tool_runner=runner)) as client:
        refs = [{"id":"r1", "speakerId":"a", "start":6., "end":10.},
                {"id":"r2", "speakerId":"b", "start":12., "end":16.}]
        payload = {**source(client), "kind":"overlap-recovery", "start":2., "end":5., "references":refs}
        for change in [{"kind":"voice-preview"}, {"references":refs[:1]}, {"references":[refs[0], {**refs[1],"speakerId":"a"}]},
                       {"end":7.}, {"references":[refs[0], {**refs[1],"start":9.}]},
                       {"targets":[{"captionId":"other","start":18.,"end":19.}]}]:
            assert client.post("/api/speech-tools/jobs", json={**payload,**change}).status_code == 422
        response = client.post("/api/speech-tools/jobs", json=payload)
        assert response.status_code == 202, response.text
        assert wait(client, response.json()["id"])["status"] == "completed"
        assert seen == refs
