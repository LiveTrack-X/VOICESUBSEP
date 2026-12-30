"""The offline release check must validate the selected model and its native stream format."""
import importlib.util
import io
from pathlib import Path
import wave

import pytest


spec = importlib.util.spec_from_file_location(
    "bundled_speech_tools_smoke", Path(__file__).resolve().parents[2] / "scripts/bundled-speech-tools-smoke.py"
)
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)


def audio(rate, seconds=6):
    out = io.BytesIO()
    with wave.open(out, "wb") as stream:
        stream.setparams((1, 2, rate, 0, "NONE", ""))
        stream.writeframes(b"\x00\x01" * (seconds * rate))
    return out.getvalue()


@pytest.mark.parametrize("separator, rate, model", [
    ("mossformer2", 16000, "alibabasglab/MossFormer2_SS_16K"),
    ("sepformer", 8000, "speechbrain/sepformer-wsj02mix"),
])
def test_check_requires_selected_engine_and_its_six_second_streams(separator, rate, model):
    assert smoke.separator_rate(separator, {"model":model}) == rate
    native = smoke.wav_record(audio(rate), rate)
    assert native["sampleRate"] == rate and native["frames"] == 6 * rate
    with pytest.raises(smoke.base.SmokeError):
        smoke.separator_rate(separator, {"model":"unexpected"})
    with pytest.raises(smoke.base.SmokeError):
        smoke.wav_record(audio(24000 - rate), rate)
    with pytest.raises(smoke.base.SmokeError):
        smoke.wav_record(audio(rate, 5), rate)
