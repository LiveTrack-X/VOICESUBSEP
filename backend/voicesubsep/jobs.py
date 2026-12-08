"""Persistent queue with one owned inference process (injected analyzers use a thread)."""

from __future__ import annotations

import copy
import math
from collections import deque
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from .storage import Storage, new_id, valid_id
from .diagnostics import Diagnostics
from .cloud_credentials import ProviderCredentials
from .recognition_preview import PREVIEW_MAX_LINES, preview_line, preview_options
from .analysis_process import AnalysisProcess, AnalysisWorkerCleanupError

Analyzer = Callable[..., dict[str, Any]]
TERMINAL = {"completed", "failed", "cancelled"}
PROGRESS_SAVE_INTERVAL = 1.0


def timestamp() -> str:
    return datetime.now(timezone.utc).isoformat()


def default_analyzer(media_path: Path, **kwargs: Any) -> dict[str, Any]:
    from .inference import analyze

    return analyze(media_path, **kwargs)


class JobManager:
    def __init__(self, storage: Storage, analyzer: Analyzer | None = None, *, diagnostics: Diagnostics | None = None,
                 provider_credentials: ProviderCredentials | None = None):
        self.storage = storage
        self.diagnostics = diagnostics
        self.provider_credentials = provider_credentials
        self.analyzer = analyzer or default_analyzer
        self._isolated = analyzer is None or analyzer is default_analyzer
        self._jobs: dict[str, dict[str, Any]] = {}
        self._cancellations: dict[str, threading.Event] = {}
        self._force_cancellations: dict[str, threading.Event] = {}
        self._provider_keys: dict[str, Callable[[], str]] = {}
        self._diarization_keys: dict[str, Callable[[], str]] = {}
        self._mutex = threading.RLock()
        self._condition = threading.Condition(self._mutex)
        self._pending: deque[str] = deque()
        self._active_job_id: str | None = None
        self._stopping = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if self._thread is not None:
            raise RuntimeError("The inference worker was already started.")
        self.storage.acquire()
        try:
            for path in self.storage.jobs.glob("*.json"):
                if not valid_id(path.stem):
                    continue
                try:
                    record = self.storage.read_json(path)
                    if record.get("id") != path.stem or record.get("status") not in TERMINAL | {"queued", "running"}:
                        continue
                    # Never silently replay a job after a crash or restart.
                    if record["status"] in {"queued", "running"}:
                        record.update(status="failed", stage="interrupted", error="The backend stopped before this job finished. Start a new analysis.", updatedAt=timestamp())
                        self.storage.write_json(path, record)
                        if self.diagnostics:
                            self.diagnostics.record("analysis", "interrupted", record["error"], level="warning", jobId=path.stem)
                    self._jobs[path.stem] = record
                except (OSError, ValueError):
                    continue
            self._thread = threading.Thread(target=self._work, name="voicesubsep-inference", daemon=True)
            self._thread.start()
        except BaseException:
            self.storage.release()
            raise

    def stop(self) -> None:
        self._stopping.set()
        with self._condition:
            for job_id, record in self._jobs.items():
                if record["status"] not in TERMINAL:
                    self._cancellations[job_id].set()
                    if self._isolated:
                        self._force_cancellations[job_id].set()
                    if record["status"] == "queued":
                        self._update(record, status="cancelled", stage="cancelled")
            self._pending.clear()
            self._condition.notify_all()
        if self._thread is not None:
            self._thread.join(timeout=5)
        # Isolated workers are terminated on server shutdown. Injected in-process
        # analyzers retain the storage lock until their cooperative worker exits.

    def _update(self, record: dict[str, Any], *, persist: bool = True, **changes: Any) -> None:
        candidate = {**record, **changes, "updatedAt": timestamp()}
        if persist:
            self.storage.write_json(self.storage.job_path(record["id"]), candidate)
        record.clear()
        record.update(candidate)

    def submit(self, request: dict[str, Any]) -> str:
        with self._mutex:
            if self._thread is None or not self._thread.is_alive() or self._stopping.is_set():
                raise RuntimeError("The inference worker is not available.")
            if sum(j["status"] not in TERMINAL for j in self._jobs.values()) >= 32:
                raise OverflowError("The analysis queue is full (32 jobs). Wait for existing jobs to finish.")
            job_id = new_id()
            provider_key = None
            diarization_key = None
            if request.get("asrProvider", "local") != "local":
                if self.provider_credentials is None:
                    raise RuntimeError("클라우드 API 키를 먼저 등록하세요.")
                try:
                    provider_key = self.provider_credentials.bind_provider_key(request["asrProvider"])
                except ValueError:
                    raise RuntimeError("클라우드 API 키를 먼저 등록하세요.") from None
            if request.get("diarization") and request.get("diarizationProvider") == "deepgram":
                if self.provider_credentials is None:
                    raise RuntimeError("Deepgram API 키를 먼저 등록하세요.")
                try:
                    diarization_key = self.provider_credentials.bind_provider_key("deepgram")
                except ValueError:
                    raise RuntimeError("Deepgram API 키를 먼저 등록하세요.") from None
            record = {"id": job_id, "status": "queued", "stage": "queued", "progress": 0.0,
                      "request": request, "createdAt": timestamp(), "updatedAt": timestamp()}
            self.storage.write_json(self.storage.job_path(job_id), record)
            self._jobs[job_id] = record
            self._cancellations[job_id] = threading.Event()
            self._force_cancellations[job_id] = threading.Event()
            if provider_key is not None:
                self._provider_keys[job_id] = provider_key
            if diarization_key is not None:
                self._diarization_keys[job_id] = diarization_key
            self._pending.append(job_id)
            self._condition.notify()
            return job_id

    def get(self, job_id: str) -> dict[str, Any]:
        with self._mutex:
            record = self._jobs.get(job_id)
            if record is None:
                raise KeyError(job_id)
            response = {key: record[key] for key in (
                "id", "status", "stage", "progress", "error", "result", "createdAt", "updatedAt",
                "recognitionPreview") if key in record}
            response["cancelRequested"] = record["status"] == "running" and bool(self._cancellations.get(job_id) and self._cancellations[job_id].is_set())
            response["canForceCancel"] = self._isolated and record["status"] == "running"
            response["forceCancelRequested"] = record["status"] == "running" and bool(self._force_cancellations.get(job_id) and self._force_cancellations[job_id].is_set())
            if record["status"] == "queued":
                pending = [identifier for identifier in self._pending if self._jobs.get(identifier, {}).get("status") == "queued"]
                blocker = self._jobs.get(self._active_job_id or "")
                blocking_job = None
                if blocker and blocker["status"] == "running":
                    request = blocker.get("request", {})
                    try:
                        media_name = self.storage.get_media(request.get("mediaId", ""))[0].get("name", "")
                    except (OSError, ValueError, TypeError):
                        media_name = ""
                    blocking_job = {"id": blocker["id"], "projectName": request.get("projectName", ""),
                                    "mediaName": media_name, "stage": blocker.get("stage", ""),
                                    "progress": blocker.get("progress", 0),
                                    "cancelRequested": self._cancellations[blocker["id"]].is_set()}
                    if self._isolated:
                        blocking_job.update(canForceCancel=True, forceCancelRequested=self._force_cancellations[blocker["id"]].is_set())
                response["queue"] = {"position": pending.index(job_id) + 1 if job_id in pending else 0,
                                     "waitingCount": len(pending), "blockingJob": blocking_job,
                                     "workerAvailable": bool(self._thread and self._thread.is_alive() and not self._stopping.is_set())}
            return copy.deepcopy(response)

    def prioritize(self, job_id: str, *, cancel_running: bool = False, expected_running_job_id: str | None = None,
                   force_running: bool = False):
        """Move one queued job first; optionally cancel exactly the reviewed blocker.

        Force termination is available only for the owned production subprocess.
        The next job cannot claim the queue slot until that process tree exits.
        """
        with self._condition:
            record = self._jobs.get(job_id)
            if record is None:
                raise KeyError(job_id)
            if not self._thread or not self._thread.is_alive() or self._stopping.is_set():
                raise RuntimeError("The inference worker is not available.")
            if record["status"] != "queued" or job_id not in self._pending:
                raise ValueError("This analysis is no longer queued. Refresh its status.")
            if force_running and (not cancel_running or not self._isolated):
                raise ValueError("Force stop is unavailable for this analysis worker.")
            if cancel_running:
                blocker = self._jobs.get(self._active_job_id or "")
                if not expected_running_job_id or not blocker or blocker["status"] != "running" or blocker["id"] != expected_running_job_id:
                    raise ValueError("The running analysis changed. Refresh and confirm again.")
                # Persist before setting the event/reordering, so a storage error
                # cannot cancel an unreported different job or silently reorder.
                self._update(blocker, stage="force cancellation requested" if force_running else "cancellation requested")
                self._cancellations[blocker["id"]].set()
                if force_running:
                    self._force_cancellations[blocker["id"]].set()
            self._pending.remove(job_id)
            self._pending.appendleft(job_id)
            self._condition.notify()
            return self.get(job_id)

    def require_idle(self) -> None:
        """Live capture must not overlap a paused/possibly un-reaped file worker."""
        with self._mutex:
            if not self._thread or not self._thread.is_alive() or self._stopping.is_set():
                raise RuntimeError("The analysis worker is unavailable. Restart the backend before starting live recognition.")
            if any(record["status"] in {"queued", "running"} for record in self._jobs.values()):
                raise PermissionError("파일 분석이 끝난 뒤 라이브 세션을 시작하세요. 로컬 모델은 동시에 실행하지 않습니다.")

    def history(self) -> list[dict]:
        with self._mutex:
            return [{"id": r["id"], "kind": "analysis", "status": r["status"],
                     "createdAt": r.get("createdAt", ""), "mediaId": r.get("request", {}).get("mediaId"),
                     "projectId": r.get("request", {}).get("projectId"),
                     "projectName": r.get("request", {}).get("projectName", ""),
                     "progress": r.get("progress", 0), "stage": r.get("stage", ""),
                     "hasResult": bool(r.get("result"))} for r in self._jobs.values()]

    def referenced_media_ids(self) -> set[str]:
        with self._mutex:
            return {r.get("request", {}).get("mediaId") for r in self._jobs.values()} - {None}

    def remove(self, job_id: str) -> None:
        with self._mutex:
            record = self._jobs[job_id]
            if record["status"] not in TERMINAL:
                raise PermissionError("Cancel the running job before removing its history.")
            self.storage.job_path(job_id).unlink(missing_ok=True)
            del self._jobs[job_id]
            self._provider_keys.pop(job_id, None)
            self._diarization_keys.pop(job_id, None)
            self._cancellations.pop(job_id, None)
            self._force_cancellations.pop(job_id, None)

    def force_cancel(self, job_id: str) -> dict[str, Any]:
        with self._mutex:
            record = self._jobs.get(job_id)
            if record is None:
                raise KeyError(job_id)
            if record["status"] in TERMINAL:
                return self.get(job_id)
            if not self._isolated or record["status"] != "running" or self._active_job_id != job_id:
                raise ValueError("Force stop is available only for this running isolated analysis.")
            self._update(record, stage="force cancellation requested")
            self._cancellations[job_id].set()
            self._force_cancellations[job_id].set()
            return self.get(job_id)

    def cancel(self, job_id: str) -> dict[str, Any]:
        with self._mutex:
            record = self._jobs.get(job_id)
            if record is None:
                raise KeyError(job_id)
            if record["status"] in TERMINAL:
                return self.get(job_id)
            self._cancellations[job_id].set()
            if record["status"] == "queued":
                self._update(record, status="cancelled", stage="cancelled")
                if job_id in self._pending:
                    self._pending.remove(job_id)
                self._provider_keys.pop(job_id, None)
                self._diarization_keys.pop(job_id, None)
            else:
                self._update(record, stage="cancellation requested")
            return self.get(job_id)

    def _claim(self, job_id: str) -> bool:
        """Caller owns _mutex: selecting and reserving the worker is atomic."""
        record = self._jobs.get(job_id)
        if record is None or record["status"] != "queued" or self._cancellations[job_id].is_set():
            self._provider_keys.pop(job_id, None)
            self._diarization_keys.pop(job_id, None)
            return False
        self._force_cancellations.setdefault(job_id, threading.Event())
        self._update(record, status="running", stage="preparing", progress=0.01)
        self._active_job_id = job_id
        return True

    def _run(self, job_id: str, *, claimed: bool = False) -> None:
        with self._mutex:
            if not claimed and not self._claim(job_id):
                return
            record = self._jobs[job_id]
            event = self._cancellations[job_id]
            force_event = self._force_cancellations[job_id]
            request = dict(record["request"])

        last_progress_save = time.monotonic()

        def recognition_preview(text: str) -> None:
            line = preview_line(text)
            if not line:
                return
            with self._mutex:
                if record["status"] != "running" or event.is_set():
                    return
                lines = [*record.get("recognitionPreview", {}).get("lines", []), line][-PREVIEW_MAX_LINES:]
                # The following progress report persists this snapshot at most once
                # per second. API polling sees each completed segment immediately.
                self._update(record, persist=False, recognitionPreview={"lines": lines, "updatedAt": timestamp()})

        def progress(stage: str, fraction: float) -> None:
            nonlocal last_progress_save
            with self._mutex:
                if record["status"] != "running" or event.is_set():
                    return
                fraction = float(fraction)
                if not math.isfinite(fraction):
                    return
                stage = str(stage)[:512]
                now = time.monotonic()
                persist = stage != record.get("stage") or now - last_progress_save >= PROGRESS_SAVE_INTERVAL
                self._update(record, persist=persist, stage=stage, progress=min(0.99, max(0.0, fraction)))
                if persist:
                    last_progress_save = now

        try:
            if event.is_set():
                with self._mutex:
                    self._update(record, status="cancelled", stage="cancelled")
                return
            _, media_path = self.storage.get_media(request["mediaId"])
            options = dict(audio_track=request["audioTrack"], mode=request["mode"],
                speaker_count=request["speakerCount"], whisper_model=request["whisperModel"],
                language=request["language"], device=request["device"],
                speaker_boundary_ms=request.get("speakerBoundaryMs", 500),
                diarization=request["diarization"],
                **({"vocabulary": request["vocabulary"]} if request.get("vocabulary") else {}),
                **({"preprocessing": request["preprocessing"]} if request.get("preprocessing") is not None else {}),
            )
            provider = request.get("asrProvider", "local")
            local_engine = request.get("localAsrEngine", "whisper")
            if provider == "local" and local_engine == "qwen":
                options.update(local_asr_engine="qwen", qwen_model=request.get("qwenModel", "1.7b"))
            if provider == "local" and local_engine == "cohere":
                options.update(local_asr_engine="cohere", cohere_model=request.get("cohereModel", "nano"))
            if request.get("diarization") and request.get("diarizationProvider", "nemotron") == "deepgram":
                diarization_key = self._diarization_keys.get(job_id)
                if diarization_key is None:
                    raise RuntimeError("Deepgram API 키를 먼저 등록하세요.")
                diarization_key()
                options.update(diarization_provider="deepgram", diarization_consent=request.get("diarizationConsent", False),
                               get_diarization_key=diarization_key)
            if provider != "local":
                if self.provider_credentials is None:
                    raise RuntimeError("클라우드 API 키를 먼저 등록하세요.")
                provider_key = self._provider_keys.get(job_id)
                if provider_key is None:
                    raise RuntimeError("클라우드 API 키를 먼저 등록하세요.")
                provider_key()
                options.update(asr_provider=provider, provider_model=request.get("providerModel"),
                               cloud_consent=request.get("cloudConsent", False),
                               get_provider_key=provider_key)
            if self._isolated:
                result = AnalysisProcess().run(media_path, options=options, track_speakers=request.get("trackSpeakers"),
                                               progress=progress, recognition_preview=recognition_preview,
                                               cancelled=event.is_set, force_cancelled=force_event.is_set)
            elif request.get("trackSpeakers"):
                from .multitrack import analyze_tracks
                result = analyze_tracks(self.analyzer, media_path, selections=request["trackSpeakers"],
                                        options=options, progress=progress, cancelled=event.is_set,
                                        recognition_preview=recognition_preview)
            else:
                result = self.analyzer(media_path, **options, progress=progress, cancelled=event.is_set,
                                       **preview_options(self.analyzer, recognition_preview))
            with self._mutex:
                if force_event.is_set():
                    self._update(record, status="cancelled", stage="cancelled")
                    return
                # An analyzer returning a completed result wins a late cancellation race.
                # Cancellation is reported only when the analyzer acknowledges it.
                self._update(record, status="completed", stage="completed", progress=1.0, result=result)
        except Exception as exc:
            with self._mutex:
                if isinstance(exc, AnalysisWorkerCleanupError):
                    self._stopping.set()
                    if self.diagnostics:
                        self.diagnostics.exception("analysis", "worker_cleanup_failed", exc, jobId=job_id)
                    self._update(record, status="failed", stage="failed", error=str(exc))
                elif force_event.is_set() or type(exc).__name__ == "AnalysisCancelled":
                    self._update(record, status="cancelled", stage="cancelled")
                else:
                    if self.diagnostics:
                        self.diagnostics.exception("analysis", "failed", exc, jobId=job_id)
                    self._update(record, status="failed", stage="failed", error=(str(exc) or type(exc).__name__)[:3000])
        finally:
            with self._mutex:
                self._provider_keys.pop(job_id, None)
                self._diarization_keys.pop(job_id, None)
                if self._active_job_id == job_id:
                    self._active_job_id = None

    def _work(self) -> None:
        try:
            while True:
                with self._condition:
                    self._condition.wait_for(lambda: self._pending or self._stopping.is_set())
                    if self._stopping.is_set():
                        break
                    job_id = self._pending.popleft()
                    claimed = self._claim(job_id)
                if claimed:
                    self._run(job_id, claimed=True)
        finally:
            self.storage.release()
