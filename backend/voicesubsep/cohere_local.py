"""Use explicitly prepared Cohere Transcribe 2 weights in a separate offline runtime."""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import wave

from .cloud_asr import CloudASRError, normalize_response
from .cohere_local_worker import SAMPLE_RATE, TRANSFORMERS_VERSION, windows


MODEL_SPECS = {
    "nano": {
        "repo": "CohereLabs/cohere-transcribe-2.0-nano",
        "revision": "5c711e69110b7a9759876fe2e1ad4d831ab7bdc8",
        "size": 912147414,
        "sha256": "4b59b6cec716eb988ac7e2e519293d42c5ddd6c615f58914849508f6d2bedc14",
    },
    "full": {
        "repo": "CohereLabs/cohere-transcribe-2.0",
        "revision": "48365bd792a8542f8a833ee468c261106a9dc80d",
        "size": 4294823566,
        "sha256": "fa297096a0ca09110b7d21c89a8987ed5e8bfbd377809221dd45f0da11319e30",
    },
}
MODEL_FILES = (
    "README.md", "alignment_tokenizer/tokenizer.json", "alignment_tokenizer/tokenizer_config.json",
    "chat_template.jinja", "config.json", "generation_config.json", "model.safetensors", "processor_config.json",
    "special_tokens_map.json", "tokenizer.json", "tokenizer_config.json",
)
PREPARE_RUNTIME = "로컬 Cohere Transcribe 2 실행환경을 준비하세요. scripts/setup-cohere.ps1을 실행한 뒤 다시 확인하세요."
PREPARE_MODEL = "선택한 로컬 Cohere Transcribe 2 모델을 준비하세요. scripts/setup-cohere.ps1에서 모델을 선택할 수 있습니다."
STAMP = "ready.json"
MAX_RESULT_BYTES = 512 * 1024
WINDOW_TIMEOUT_SECONDS = 600
# Start the real interpreter, not Windows' venv redirector. It must remain a
# single owned PID so the worker can be stopped before removing temporary files.
_BOOTSTRAP = """
import runpy
import sys
import sysconfig
runtime = sys.argv.pop(1)
sys.prefix = sys.exec_prefix = runtime
sys.path.insert(0, sysconfig.get_path('purelib', vars={'base': runtime, 'platbase': runtime}))
runpy.run_path(sys.argv.pop(1), run_name='__main__')
"""


def data_root() -> Path:
    if os.name == "nt":
        return Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / "VOICESUBSEP"
    return Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "VOICESUBSEP"


def _read_stamp(path: Path) -> dict:
    try:
        with path.open("rb") as handle:
            raw = handle.read(4097)
        if len(raw) <= 4096:
            stamp = json.loads(raw)
            if isinstance(stamp, dict):
                return stamp
    except (OSError, UnicodeError, ValueError):
        pass
    return {}


def _runtime_dir() -> Path:
    return data_root() / "runtime" / "cohere-transcribe-2"


def _runtime() -> Path | None:
    home = _runtime_dir()
    runner = Path(__file__).with_name("cohere_local_worker.py")
    stamp = _read_stamp(home / STAMP)
    if stamp.get("transformers") != TRANSFORMERS_VERSION or not isinstance(stamp.get("basePython"), str):
        return None
    python = Path(stamp["basePython"])
    sites = [home / "Lib" / "site-packages"] if os.name == "nt" else list(home.glob("lib/python*/site-packages"))
    required = ("torch/__init__.py", "torchaudio/__init__.py", "transformers/models/cohere_asr_v2/__init__.py")
    if (python.is_absolute() and python.is_file() and runner.is_file()
            and any(all((site / module).is_file() for module in required) for site in sites)):
        return python.resolve()
    return None


def _model_path(model: str) -> Path | None:
    details = MODEL_SPECS.get(model)
    if details is None:
        return None
    model_path = data_root() / "models" / "cohere-transcribe-2" / model
    stamp = _read_stamp(model_path / STAMP)
    if stamp.get("revision") != details["revision"] or stamp.get("sha256") != details["sha256"]:
        return None
    try:
        if ((model_path / "model.safetensors").stat().st_size == details["size"]
                and all((model_path / file).is_file() and (model_path / file).stat().st_size > 0 for file in MODEL_FILES)):
            return model_path.resolve()
    except OSError:
        pass
    return None


def status() -> tuple[bool, dict[str, bool], str | None]:
    available = _runtime() is not None
    models = {name: available and _model_path(name) is not None for name in MODEL_SPECS}
    issue = PREPARE_RUNTIME if not available else None if any(models.values()) else PREPARE_MODEL
    return available, models, issue


def require_model(model: str) -> tuple[Path, Path]:
    if model not in MODEL_SPECS:
        raise RuntimeError("지원하지 않는 로컬 Cohere Transcribe 2 모델입니다.")
    python = _runtime()
    if python is None:
        raise RuntimeError(PREPARE_RUNTIME)
    model_path = _model_path(model)
    if model_path is None:
        raise RuntimeError(PREPARE_MODEL)
    return python, model_path


def effective_device(requested: str) -> str:
    stamp = _read_stamp(_runtime_dir() / STAMP)
    return "cpu" if requested == "cuda" and stamp.get("device") == "cpu" else requested


def _environment() -> dict[str, str]:
    names = {"PATH", "SYSTEMROOT", "WINDIR", "TMP", "TEMP", "TMPDIR", "LOCALAPPDATA", "APPDATA",
             "USERPROFILE", "HOME", "LANG", "LC_ALL", "CUDA_VISIBLE_DEVICES", "USERNAME", "USER", "LOGNAME"}
    environment = {key: value for key, value in os.environ.items() if key.upper() in names}
    environment.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                       DISABLE_TELEMETRY="1", DO_NOT_TRACK="1", TOKENIZERS_PARALLELISM="false")
    return environment


def _start_worker(args: list[str], output: Path, log):
    # Frozen PyInstaller apps redirect DLL lookup to their bundled Python/Torch.
    # Restore system lookup during the launch of the separate Python runtime.
    kernel = None
    if os.name == "nt" and getattr(sys, "frozen", False):
        import ctypes

        kernel = ctypes.windll.kernel32
        kernel.SetDllDirectoryW(None)
    try:
        return subprocess.Popen(args, cwd=output, env=_environment(), stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    finally:
        if kernel is not None:
            kernel.SetDllDirectoryW(str(sys._MEIPASS))


def _read_window(path: Path, window: tuple[int, int, int, int]) -> list[dict]:
    read_start, read_end, owned_start, owned_end = window
    with path.open("rb") as handle:
        raw = handle.read(MAX_RESULT_BYTES + 1)
    if len(raw) > MAX_RESULT_BYTES:
        raise RuntimeError("로컬 Cohere 전사 결과가 너무 큽니다.")
    try:
        payload = json.loads(raw)
        if not isinstance(payload, dict):
            raise ValueError("Invalid response")
        timed = normalize_response(payload, "cohere", (read_end - read_start) / SAMPLE_RATE, read_start / SAMPLE_RATE)
    except (ValueError, UnicodeError, CloudASRError) as exc:
        raise RuntimeError("로컬 Cohere 응답에서 원본과 맞는 단어 시간을 얻지 못했습니다.") from exc
    records = []
    for segment in timed:
        # A context word belongs to the window containing its midpoint. Retain
        # model times and punctuation without manufacturing a boundary time.
        words = [word for word in segment["words"]
                 if owned_start / SAMPLE_RATE <= (word["start"] + word["end"]) / 2 < owned_end / SAMPLE_RATE]
        if words:
            records.append({"start": words[0]["start"], "end": max(word["end"] for word in words),
                            "text": "".join(word["text"] for word in words).strip(), "words": words})
    return records


def transcribe(path: Path, *, model: str, language: str, device: str, progress, cancelled, recognition_preview=None) -> list[dict]:
    from .inference import _checkpoint

    _checkpoint(cancelled)
    python, model_path = require_model(model)
    with wave.open(str(path), "rb") as source:
        if (source.getframerate(), source.getnchannels(), source.getsampwidth()) != (SAMPLE_RATE, 1, 2):
            raise RuntimeError("로컬 Cohere 분석에는 16 kHz 모노 PCM 음성이 필요합니다.")
        total = source.getnframes()
    if total <= 0:
        raise RuntimeError("로컬 Cohere에서 분석할 음성이 없습니다.")
    worker = Path(__file__).with_name("cohere_local_worker.py").resolve()
    records = []
    with tempfile.TemporaryDirectory(prefix="voicesubsep-cohere-") as temporary:
        output = Path(temporary)
        progress("로컬 Cohere Transcribe 2 모델을 불러오는 중", 0.10)
        with (output / "worker.log").open("wb") as log:
            process = _start_worker(
                [str(python), "-I", "-S", "-c", _BOOTSTRAP, str(_runtime_dir()), str(worker), str(path.resolve()),
                 str(model_path), str(output), language, device],
                output, log,
            )
        try:
            for index, window in enumerate(windows(total)):
                result = output / f"{index}.json"
                deadline = time.monotonic() + WINDOW_TIMEOUT_SECONDS
                while not result.is_file():
                    _checkpoint(cancelled)
                    if process.poll() is not None and not result.is_file():
                        # Raw optional-runtime output can contain local paths.
                        raise RuntimeError("로컬 Cohere 실행이 중단되었습니다. 모델과 별도 실행환경을 확인하세요.")
                    if time.monotonic() >= deadline:
                        raise RuntimeError("로컬 Cohere가 오디오 구간을 처리하는 데 시간이 너무 오래 걸렸습니다.")
                    time.sleep(.05)
                _checkpoint(cancelled)
                timed = _read_window(result, window)
                records.extend(timed)
                if recognition_preview is not None:
                    for record in timed:
                        recognition_preview(record["text"])
                result.unlink()
                progress("로컬 Cohere Transcribe 2 전사", 0.10 + .54 * window[3] / total)
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                raise RuntimeError("로컬 Cohere 실행을 종료하지 못했습니다.") from None
            if process.returncode:
                raise RuntimeError("로컬 Cohere 실행을 완료하지 못했습니다.")
        finally:
            if process.poll() is None:
                process.kill()
            process.wait(timeout=5)
    return records
