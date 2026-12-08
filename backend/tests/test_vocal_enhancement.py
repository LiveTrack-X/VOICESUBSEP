from __future__ import annotations

import hashlib
from io import BytesIO
from pathlib import Path
import shutil
import time
import wave

from fastapi.testclient import TestClient
import pytest

from voicesubsep.app import create_app
from voicesubsep import vocal_enhancement as demucs
from voicesubsep import vst_api, vst_host


class ModelResponse(BytesIO):
    def geturl(self):
        return demucs.MODEL_URL


def test_model_preparation_is_explicit_and_rejects_corrupt_bytes(tmp_path, monkeypatch):
    model = tmp_path / demucs.MODEL_FILE
    official = b"official model fixture"
    monkeypatch.setattr(demucs, "model_path", lambda: model)
    monkeypatch.setattr(demucs, "_runtime_available", lambda: True)
    monkeypatch.setattr(demucs, "MODEL_BYTES", len(official))
    monkeypatch.setattr(demucs, "MODEL_SHA256", hashlib.sha256(official).hexdigest())
    for name in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE"):
        monkeypatch.delenv(name, raising=False)
    attempts = []

    def open_model(url, timeout):
        assert url == demucs.MODEL_URL and timeout == 30
        attempts.append(url)
        return ModelResponse(b"x" * len(official) if len(attempts) == 1 else official)

    monkeypatch.setattr(demucs, "urlopen", open_model)
    assert not demucs.vocal_enhancement_status()["ready"] and attempts == []
    with pytest.raises(RuntimeError, match="SHA-256"):
        demucs.prepare_model()
    assert not model.exists()
    assert demucs.prepare_model()["ready"]
    assert demucs.prepare_model()["ready"] and len(attempts) == 2
    assert model.read_bytes() == official


def test_demucs_only_can_submit_analysis_and_preview_without_vst(tmp_path, monkeypatch):
    def audio_bytes():
        buffer = BytesIO()
        with wave.open(buffer, "wb") as wav:
            wav.setparams((2, 2, 48000, 0, "NONE", "not compressed"))
            wav.writeframes(b"\x10\0\x20\0" * 48000)
        return buffer.getvalue()

    enhance_calls = []

    def enhance(source, destination, *, device, cancelled, progress):
        enhance_calls.append(device)
        shutil.copyfile(source, destination)
        return {**vst_host._pcm_wav_info(destination), "engine": "demucs", "warnings": []}

    monkeypatch.setattr(demucs, "enhance_vocals", enhance)
    monkeypatch.setattr(demucs, "require_model", lambda: Path("fixture.pt"))
    monkeypatch.setattr(vst_api, "runtime_status", lambda: {"available": False, "issue": "Pedalboard absent", "version": None})
    monkeypatch.setattr(vst_api, "_extract_preview", lambda *args: args[-2].write_bytes(audio_bytes()))
    monkeypatch.setattr(vst_host, "process_chain", lambda *_: pytest.fail("Demucs-only must skip the VST runtime and bypass copy"))
    app = create_app(data_dir=tmp_path / "data",
                     probe=lambda _: {"duration": 1., "audioTracks": [{"index": 0, "channels": 2, "label": "selected"}]},
                     analyzer=lambda _, **kwargs: {"captions": [], "speakers": [], "duration": 1,
                                                  "warnings": [], "settings": kwargs["preprocessing"]})
    selected = {"chain": [], "vocalEnhancement": {"engine": "demucs"}}
    with TestClient(app, base_url="http://127.0.0.1:8787") as client:
        source = client.post("/api/media", files={"file": ("mix.wav", audio_bytes(), "audio/wav")}).json()["id"]
        base = {"mediaId": source, "audioTrack": 0}
        submitted = client.post("/api/jobs", json={**base, "speakerCount": 1, "preprocessing": selected})
        assert submitted.status_code == 202, submitted.text
        preview = client.post("/api/vst/previews", json={**base, **selected})
        assert preview.status_code == 202, preview.text
        deadline = time.monotonic() + 3
        while True:
            record = client.get(f"/api/vst/previews/{preview.json()['id']}").json()
            if record["status"] in {"completed", "failed"} or time.monotonic() > deadline:
                break
            time.sleep(.01)
        assert record["status"] == "completed", record
        assert record["report"]["vocalEnhancement"]["inputFrames"] == 48000
        assert record["report"]["vocalEnhancement"]["outputFrames"] == 48000
        assert enhance_calls == ["cpu"]
        for config in ({"engine": "other"}, {"engine": "demucs", "path": "unexpected.pt"}):
            response = client.post("/api/vst/previews", json={**base, **selected, "vocalEnhancement": config})
            assert response.status_code == 422
