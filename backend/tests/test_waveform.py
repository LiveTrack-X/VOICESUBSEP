import array
import base64
import io
import math
import shutil
import subprocess
import threading
import wave

from fastapi.testclient import TestClient
import pytest

from voicesubsep.app import create_app
from voicesubsep import waveform


def tone():
    values = array.array("h", [round(12000 * math.sin(2 * math.pi * 440 * i / 8000)) for i in range(8000)] + [0] * 8000)
    stream = io.BytesIO()
    with wave.open(stream,"wb") as out:
        out.setparams((1,2,8000,0,"NONE","not compressed"));out.writeframes(values.tobytes())
    return stream.getvalue()


def test_waveform_bounded_bins_silence_original_time_and_cache(tmp_path, monkeypatch):
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        pytest.skip("FFmpeg required")
    with TestClient(create_app(data_dir=tmp_path),base_url="http://127.0.0.1:8787") as client:
        source=tone()
        info=client.post("/api/media",files={"file":("source.wav",source,"audio/wav")}).json()
        path=f"/api/media/{info['id']}/waveform?audioTrack=0&points=128"
        response=client.get(path)
        assert response.status_code==200,response.text
        value=response.json()
        assert value["duration"]==pytest.approx(2)
        assert value["peaks"]["secondsPerPoint"]==pytest.approx(2/128)
        peaks=value["peaks"]["values"]
        assert len(peaks)==128 and max(peaks)<1
        assert min(peaks[2:60])>.25
        assert max(peaks[70:])<.001
        monkeypatch.setattr(waveform,"extract_peaks",lambda *a,**kw: pytest.fail("Cache was not reused"))
        assert client.get(path).json()==value
        assert client.get(info["url"]).content==source
        assert client.get(path.replace("points=128","points=100000")).status_code==422


def test_active_waveform_protects_cache_without_holding_up_other_requests(tmp_path,monkeypatch):
    entered,release=threading.Event(),threading.Event()
    def extract(*args,**kwargs):
        if kwargs.get("start") is None:
            entered.set();assert release.wait(3)
        return {"values":[0]*128,"secondsPerPoint":1/128,"requestedPoints":128}
    monkeypatch.setattr(waveform,"extract_peaks",extract)
    probe=lambda _: {"duration":1,"audioTracks":[{"index":0,"channels":1,"label":"A"}]}
    with TestClient(create_app(data_dir=tmp_path,probe=probe),base_url="http://127.0.0.1:8787") as client:
        info=client.post("/api/media",files={"file":("test.wav",b"fixture","audio/wav")}).json()
        path=f"/api/media/{info['id']}/waveform?audioTrack=0&points=128"
        results=[]
        thread=threading.Thread(target=lambda:results.append(client.get(path)));thread.start()
        try:
            assert entered.wait(2)
            assert client.delete(f"/api/media/{info['id']}").status_code==409
            assert client.get(path).status_code==429
            # The detail slot can finish independently while the timeline
            # continues to protect this same media from cache cleanup.
            assert client.get(path + "&start=0&end=0.25").status_code == 200
            assert client.delete(f"/api/media/{info['id']}").status_code == 409
        finally:
            release.set();thread.join(3)
        assert results[0].status_code==200
        assert client.delete(f"/api/media/{info['id']}").status_code==200


def test_word_waveform_uses_source_window_without_polluting_timeline_cache(tmp_path):
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        pytest.skip("FFmpeg required")
    with TestClient(create_app(data_dir=tmp_path), base_url="http://127.0.0.1:8787") as client:
        info = client.post("/api/media", files={"file": ("source.wav", tone(), "audio/wav")}).json()
        path = f"/api/media/{info['id']}/waveform?audioTrack=0&points=128"
        full = client.get(path).json()
        response = client.get(path + "&start=0.75&end=1.25")
        assert response.status_code == 200, response.text
        value = response.json()
        assert value["start"] == .75 and value["duration"] == .5
        assert client.get(path + "&viewport=true&start=0.75&end=1.25").json() == value
        assert client.get(path + "&viewport=true").status_code == 422
        assert client.get(path + "&viewport=true&preview=true&start=0&end=1").status_code == 422
        assert value["peaks"]["secondsPerPoint"] == 32 / 8000
        peaks = value["peaks"]["values"]
        assert min(peaks[1:60]) > .25 and max(peaks[65:]) < .001
        assert max(client.get(path + "&start=1.25&end=1.75").json()["peaks"]["values"]) == 0
        assert client.get(path).json() == full
        assert len(list(tmp_path.rglob("waveform-*.json"))) == 1


def test_word_waveform_rejects_incomplete_and_unbounded_ranges(tmp_path, monkeypatch):
    def probe(_):
        return {"duration": 90, "audioTracks": [{"index": 0, "channels": 1, "label": "A"}]}

    monkeypatch.setattr(waveform, "extract_peaks", lambda *a, **kw: pytest.fail("Invalid range reached decoder"))
    with TestClient(create_app(data_dir=tmp_path, probe=probe), base_url="http://127.0.0.1:8787") as client:
        info = client.post("/api/media", files={"file": ("source.wav", b"fixture", "audio/wav")}).json()
        path = f"/api/media/{info['id']}/waveform?audioTrack=0"
        for query in ["start=1", "end=1", "start=-1&end=2", "start=2&end=2", "start=89&end=91",
                      "start=1&end=43", "start=12&end=8", "start=10&end=inf"]:
            assert client.get(f"{path}&{query}").status_code == 422, query


def test_word_waveform_preserves_delayed_track_after_seek(tmp_path):
    binary = shutil.which("ffmpeg")
    if not binary:
        pytest.skip("FFmpeg required")
    source = tmp_path / "delayed.mkv"
    subprocess.run([binary, "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono:d=4",
                    "-itsoffset", "2.25", "-f", "lavfi", "-i", "sine=frequency=350:duration=1.75:sample_rate=8000",
                    "-map", "0:a", "-map", "1:a", "-c:a", "pcm_s16le", str(source)], check=True, timeout=10)
    peaks = waveform.extract_peaks(source, start=1.25, duration=2, audio_track=1, points=128)["values"]
    assert len(peaks) == 128
    assert max(peaks[:63]) < .001
    assert min(peaks[65:]) > .1
    samples = array.array("h", base64.b64decode(waveform.preview_pcm(source, 1.25, 2, 1)))
    assert len(samples) == 32000
    assert not any(samples[:15900])
    assert max(samples[16100:]) > 1000


def test_bounded_preview_uses_source_time_and_never_caches_pcm(tmp_path):
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        pytest.skip("FFmpeg required")
    with TestClient(create_app(data_dir=tmp_path), base_url="http://127.0.0.1:8787") as client:
        info = client.post("/api/media", files={"file": ("소리.wav", tone(), "audio/wav")}).json()
        url = f"/api/media/{info['id']}/waveform?preview=true"
        for query in ["audioTrack=0", "audioTrack=0&start=1", "audioTrack=9&start=0&end=1",
                      "audioTrack=0&start=0&end=3", "audioTrack=0&start=1&end=0.5"]:
            assert client.get(url + "&" + query).status_code == 422
        data = client.get(url + "&audioTrack=0&start=0.75&end=1.25").json()
        assert data["sampleRate"] == 16000 and data["start"] == 0.75 and data["duration"] == 0.5
        samples = array.array("h", base64.b64decode(data["pcm16le"]))
        assert len(samples) == 8000 and max(samples[:3900]) > 8000 and not any(samples[4100:])
        assert not list(tmp_path.rglob("waveform-*.json"))
        normal = client.get(f"/api/media/{info['id']}/waveform?audioTrack=0&start=0.75&end=1.25").json()
        assert "pcm16le" not in normal and "peaks" in normal


def test_long_viewport_peaks_are_bounded_and_cannot_enable_long_audio_download(tmp_path, monkeypatch):
    seen = []
    def capture(_, **params):
        seen.append(params)
        return {"values": [0] * 128, "secondsPerPoint": params["duration"] / 128}
    monkeypatch.setattr(waveform, "extract_peaks", capture)
    probe = lambda _: {"duration": 28800, "audioTracks": [{"index": 0, "channels": 1, "label": "A"}]}
    with TestClient(create_app(data_dir=tmp_path, probe=probe), base_url="http://127.0.0.1:8787") as client:
        info = client.post("/api/media", files={"file": ("test.wav", b"fixture", "audio/wav")}).json()
        path = f"/api/media/{info['id']}/waveform?audioTrack=0&points=2000&start=14400&end=14700"
        assert client.get(path + "&viewport=true").status_code == 200
        for url in (path, path + "&preview=true", path + "&preview=true&viewport=true",
                    path.replace("14700", "14700.01") + "&viewport=true"):
            assert client.get(url).status_code == 422
        assert len(seen) == 1
        assert seen[0]["start"] == 14400 and seen[0]["duration"] == 300


def test_short_audio_timestamp_gaps_match_peaks_preview_and_review_audio(tmp_path):
    binary = shutil.which("ffmpeg")
    if not binary:
        pytest.skip("FFmpeg required")
    # 40 ms discontinuity, smaller than FFmpeg's default 100 ms correction.
    from voicesubsep.overlap_recovery import _extract_original
    source = tmp_path / "join.mkv"
    subprocess.run([binary, "-v", "error", "-f", "lavfi", "-i",
                    "sine=frequency=500:sample_rate=8000:duration=2,asetnsamples=n=160:p=0,"
                    "asetpts='PTS+320*gte(T,1)'", "-c:a", "pcm_s16le", str(source)], check=True)
    for start in (None, 0.):
        peaks = waveform.extract_peaks(source, start=start, duration=2.04, audio_track=0, points=204)
        assert max(peaks["values"][101:103]) < .001
        assert min(peaks["values"][94:99]) > .09
        assert min(peaks["values"][105:110]) > .09
    preview = base64.b64decode(waveform.preview_pcm(source, 0, 2.04, 0))
    target = tmp_path / "review.wav"
    _extract_original(source, 0, 0, 32640, target, lambda: False, sample_rate=16000, fast_seek=True)
    with wave.open(str(target)) as wav:
        review = wav.readframes(32640)
    for raw in (preview, review):
        samples = array.array("h", raw)
        assert len(samples) == 32640
        assert max(abs(x) for x in samples[16160:16480]) < 32
        assert max(samples[16800:17000]) > 3000


def test_existing_overview_recomputed_once_for_timestamp_aware_peaks(tmp_path, monkeypatch):
    from voicesubsep.media_cache import signature
    from voicesubsep.storage import Storage
    storage = Storage(tmp_path)
    storage.initialize()
    media_id = "a" * 32
    directory = storage.media_dir(media_id)
    directory.mkdir()
    source = directory / "source.mp4"
    source.write_bytes(b"media")
    storage.write_json(directory / "metadata.json",
        {"storedName": source.name, "duration": 42, "audioTracks": [{"index": 1}]})
    cache = directory / "waveform-1-2000.json"
    storage.write_json(cache, {"sourceSignature": signature(source), "waveform": {"old": True}})
    calls = []
    monkeypatch.setattr(waveform, "extract_peaks", lambda *a, **kw: calls.append(kw) or {"values": [1]})
    service = waveform.Waveforms(storage)
    first = service.get(media_id, 1)
    assert first.get("peaks") == {"values": [1]}
    assert service.get(media_id, 1) == first
    assert len(calls) == 1
