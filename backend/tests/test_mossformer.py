"""MossFormer is optional. Only a requested, verified checkpoint may be used."""
import hashlib
from pathlib import Path
import shutil
from types import SimpleNamespace

import numpy as np
import pytest

from voicesubsep import mossformer as moss, overlap_recovery as recovery, overlap_model_cache as cache
from voicesubsep.inference import AnalysisCancelled
from voicesubsep.speech_tools_api import SpeechToolRequest


def test_optional_selector_is_scoped_and_cannot_be_a_url():
    req = {"mediaId": "a"*32, "sourceIdentity": {"sha256": "b"*64,"bytes":40},
           "kind":"overlap-recovery", "audioTrack":1, "start":1., "end":3.}
    assert SpeechToolRequest.model_validate(req).separator == "sepformer"
    assert SpeechToolRequest.model_validate({**req,"separator":"mossformer2"}).separator == "mossformer2"
    assert SpeechToolRequest(kind="prepare-overlap", separator="mossformer2").separator == "mossformer2"
    for change in [{"separator":"https://invalid"}, {"kind":"voice-preview","separator":"mossformer2"},
                   {"kind":"word-retranscribe","separator":"mossformer2"}]:
        with pytest.raises(ValueError):
            SpeechToolRequest.model_validate({**req,**change})


def test_separate_model_and_read_only_status(monkeypatch, tmp_path):
    monkeypatch.setattr(cache, "model_directory", lambda: tmp_path / "sep")
    monkeypatch.setattr(moss, "_runtime", lambda: None)
    monkeypatch.setattr(moss, "_download", lambda *_: pytest.fail("Implicit download"))
    assert moss.model_status()["runtimeAvailable"] and not moss.model_status()["ready"]
    with pytest.raises(RuntimeError):
        moss.require_model()
    assert not list(tmp_path.iterdir())
    assert moss.REVISION == "407cb030cd66340918ebb6c8cc63b18f8592cdbe"
    assert moss.MODEL_ID == "alibabasglab/MossFormer2_SS_16K"
    assert moss.CHECKPOINT == "last_best_checkpoint.pt"
    assert moss.MANIFEST == (670353271, "00a3a48bda492db1e829b85dd443f8f43a43039a3e90f1a24962ea9caf14a11a")


def test_pinned_download_only_on_explicit_prepare_and_cleanup(monkeypatch,tmp_path):
    monkeypatch.setattr(cache,"model_directory",lambda:tmp_path/"sep")
    monkeypatch.setattr(moss,"_runtime",lambda:None)
    for key in ("HF_HUB_OFFLINE","TRANSFORMERS_OFFLINE"):
        monkeypatch.delenv(key,raising=False)
    content=b"model"
    monkeypatch.setattr(moss,"MANIFEST",(len(content),hashlib.sha256(content).hexdigest()))
    hit=[]
    def download(staging):
        hit.append(True)
        path=staging/moss.CHECKPOINT
        path.write_bytes(content)
        return path
    monkeypatch.setattr(moss,"_download",download)
    with pytest.raises(AnalysisCancelled):
        moss.prepare_model(progress=lambda *a:None,cancelled=lambda:bool(hit))
    with pytest.raises(RuntimeError):
        moss.require_model()
    result=moss.prepare_model(progress=lambda *a:None,cancelled=lambda:False)
    path=moss.require_model()
    assert path==tmp_path/moss.REVISION/moss.CHECKPOINT
    assert result["model"]==moss.MODEL_ID and path.read_bytes()==content
    moss.prepare_model(progress=lambda *a:None,cancelled=lambda:False)
    assert len(hit)==2
    path.write_bytes(b"error")
    assert not moss.model_status()["ready"]
    monkeypatch.setenv("HF_HUB_OFFLINE","1")
    with pytest.raises(RuntimeError,match="오프라인"):
        moss.prepare_model(progress=lambda *a:None,cancelled=lambda:False)
    assert len(hit)==2


def test_moss_recovery_keeps_16k_audio_clock_and_whisper_local(monkeypatch,tmp_path):
    if not shutil.which("ffmpeg"):
        pytest.skip("needs FFmpeg")
    source=tmp_path/"source.wav"
    out=tmp_path/"result"
    rate=16000
    recovery._write_pcm(source,.1*np.sin(np.arange(rate*6)*.5),rate)
    monkeypatch.setattr(cache,"require_model",lambda:pytest.fail("Must not require SepFormer"))
    monkeypatch.setattr(moss,"require_model",lambda:tmp_path/"model.pt")
    monkeypatch.setattr(moss,"separate",lambda samples,*a:np.stack([samples*.3,samples*.7],axis=1))
    monkeypatch.setattr(recovery,"_resolve_local_whisper",lambda _:tmp_path)
    calls=[]
    def transcribe(path,**kwargs):
        calls.append(len(recovery._read_pcm(path)))
        return [{"text":"테스트","start":0.02,"end":1.2}], []
    monkeypatch.setattr(recovery,"_transcribe_candidate",transcribe)
    result=recovery.recover_overlap(source,audio_track=0,start=1.1234,end=4.1234,
        whisper_model="small",language="ko",vocabulary=[],output_dir=out,progress=lambda *_:None,
        cancelled=lambda:False,separator="mossformer2")
    assert result["model"]==moss.MODEL_ID and result["revision"]==moss.REVISION
    assert calls==[48000,48000]
    assert not any("8 kHz" in w for w in result["warnings"])
    assert sorted(p.name for p in out.iterdir())==["original.wav","stream-1.wav","stream-2.wav"]
    for stream in result["streams"]:
        assert len(recovery._read_pcm(out/stream["audioFile"]))==48000
        assert stream["captions"][0]["speakerId"] is None
        assert stream["captions"][0]["start"]==pytest.approx(1.1434,abs=1/16000)


def test_separation_strict_state_only_and_bounded_memory(monkeypatch,tmp_path):
    calls=[]
    class Network:
        def load_state_dict(self,state,strict):
            calls.append(("loaded",state,strict))
        def eval(self):
            calls.append("eval")
            return self
    class Torch:
        @staticmethod
        def load(path,**kwargs):
            calls.append((path,kwargs))
            return {"model":"weights"}
    def make(args):
        assert args.num_spks==2 and args.num_mossformer_layer==24
        return SimpleNamespace(model=Network())
    monkeypatch.setattr(moss,"_runtime",lambda:(Torch,make))
    moss.load_separator(tmp_path/"m.pt",lambda:False)
    assert calls==[(tmp_path/"m.pt",{"map_location":"cpu","weights_only":True}),("loaded","weights",True),"eval"]
