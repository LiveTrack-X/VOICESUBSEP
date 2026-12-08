import json
import os
import time
import wave

import pytest
from fastapi.testclient import TestClient

from voicesubsep import cohere_local, inference
from voicesubsep.app import create_app
from voicesubsep.cohere_local_worker import CORE_FRAMES, SAMPLE_RATE, windows


def test_only_verified_runtime_and_complete_requested_model_report_ready(tmp_path, monkeypatch):
    monkeypatch.setattr(cohere_local, "data_root", lambda: tmp_path)
    monkeypatch.setitem(cohere_local.MODEL_SPECS, "nano", {"revision": "rev", "sha256": "hash", "size": 3})
    assert cohere_local.status()[:2] == (False, {"nano": False, "full": False})
    runtime = tmp_path / "runtime" / "cohere-transcribe-2"
    python = runtime / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    python.parent.mkdir(parents=True)
    python.touch()
    (runtime / "ready.json").write_text(json.dumps({"transformers": "5.27.0", "device": "cpu", "basePython": str(python)}))
    assert cohere_local.status()[:2] == (False, {"nano": False, "full": False})
    site = runtime / ("Lib/site-packages" if os.name == "nt" else "lib/python3.12/site-packages")
    for module in ("torch/__init__.py", "torchaudio/__init__.py", "transformers/models/cohere_asr_v2/__init__.py"):
        path = site / module
        path.parent.mkdir(parents=True)
        path.touch()
    assert cohere_local.status()[:2] == (True, {"nano": False, "full": False})
    assert cohere_local.effective_device("cuda") == "cpu"
    model = tmp_path / "models" / "cohere-transcribe-2" / "nano"
    for name in cohere_local.MODEL_FILES:
        file = model / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(b"abc")
    (model / "ready.json").write_text('{"revision":"rev","sha256":"hash"}')
    assert cohere_local.require_model("nano") == (python.resolve(), model.resolve())
    assert cohere_local.status()[:2] == (True, {"nano": True, "full": False})
    (model / "model.safetensors").write_bytes(b"ab")
    assert cohere_local.status()[1] == {"nano": False, "full": False}
    with pytest.raises(RuntimeError, match="모델을 준비"):
        cohere_local.require_model("nano")


def test_model_word_times_are_shifted_once_and_context_is_not_duplicated(tmp_path):
    output = tmp_path / "1.json"
    output.write_text(json.dumps({"text": "이전 자막", "words": [
        {"word": "이전", "start": .3, "end": .6},
        {"word": "자막", "start": 1.2, "end": 1.5},
    ]}), encoding="utf-8")
    first, second = list(windows(CORE_FRAMES + 5 * SAMPLE_RATE))
    assert first[1] == 29 * SAMPLE_RATE and second[0] == 27 * SAMPLE_RATE
    assert cohere_local._read_window(output, second) == [{
        "text": "자막", "start": 28.2, "end": 28.5,
        "words": [{"text": " 자막", "start": 28.2, "end": 28.5}],
    }]
    output.write_text('{"text":"no timestamp","words":[]}', encoding="utf-8")
    with pytest.raises(RuntimeError, match="단어 시간"):
        cohere_local._read_window(output, second)


def test_cancelled_local_worker_is_reaped(tmp_path, monkeypatch):
    class Worker:
        killed = False
        waited = False

        def poll(self):
            return 1 if self.killed else None

        def kill(self):
            self.killed = True

        def wait(self, timeout):
            self.waited = True

    source = tmp_path / "source.wav"
    with wave.open(str(source), "wb") as stream:
        stream.setparams((1, 2, SAMPLE_RATE, 0, "NONE", "not compressed"))
        stream.writeframes(b"\0\0" * SAMPLE_RATE)
    process = Worker()
    checkpoints = iter((False, True))
    monkeypatch.setattr(cohere_local, "require_model", lambda model: (tmp_path / "python", tmp_path))
    monkeypatch.setattr(cohere_local, "_start_worker", lambda *_: process)
    with pytest.raises(inference.AnalysisCancelled):
        cohere_local.transcribe(source, model="nano", language="ko", device="cpu",
                               progress=lambda *_: None, cancelled=lambda: next(checkpoints))
    assert process.killed and process.waited


def test_cohere_choice_reaches_batch_job_without_cloud_credentials(tmp_path, monkeypatch):
    requested = []

    def require_model(model):
        requested.append(model)
        if model == "full":
            raise RuntimeError("not prepared")

    def analyze(path, *, local_asr_engine, cohere_model, **kwargs):
        assert (local_asr_engine, cohere_model) == ("cohere", "nano")
        assert "get_provider_key" not in kwargs
        return {"captions": [], "speakers": [], "duration": 1, "warnings": []}

    monkeypatch.setattr(cohere_local, "require_model", require_model)
    app = create_app(data_dir=tmp_path / "data", analyzer=analyze,
                     probe=lambda _: {"duration": 1, "audioTracks": [{"index": 0, "label": "Track", "channels": 1}]})
    with TestClient(app, base_url="http://127.0.0.1:8787") as client:
        media = client.post("/api/media", files={"file": ("synthetic.wav", b"fixture")}).json()
        request = {"mediaId": media["id"], "speakerCount": 1, "audioTrack": 0, "diarization": False,
                   "localAsrEngine": "cohere", "language": "ko", "device": "cpu"}
        assert client.post("/api/jobs", json={**request, "language": "ru"}).status_code == 422
        assert client.post("/api/jobs", json={**request, "cohereModel": "full"}).status_code == 422
        response = client.post("/api/jobs", json=request)
        assert response.status_code == 202, response.text
        route = f"/api/jobs/{response.json()['id']}"
        deadline = time.monotonic() + 15
        while True:
            job = client.get(route).json()
            if job["status"] in {"completed", "failed", "cancelled"} or time.monotonic() >= deadline:
                break
            time.sleep(.01)
        assert job["status"] == "completed", job
    assert requested == ["full", "nano"]
