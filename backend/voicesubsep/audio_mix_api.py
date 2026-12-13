"""Persistent local mixer queue; register under the host app's security middleware."""
from __future__ import annotations

import copy
import math
import shutil
import threading
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field

from .audio_mixing import mix_audio, validate_mix, preview_audio, validate_preview
from .export_options import ExportOptions
from .media import probe_media
from .media_identity import verify_snapshot_media, verify_snapshot_source
from .render_jobs import RenderJobManager, TERMINAL
from .rendering import RenderCancelled, checkpoint, preflight
from .storage import Storage, valid_id


class MixTrack(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    mediaId: str = Field(pattern=r"^[a-f0-9]{32}$")
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    audioTrack: int = Field(ge=0, le=4096)
    gainDb: float = Field(ge=-60, le=12)
    offsetSeconds: float = Field(ge=-604800, le=604800)
    muted: bool = False


class MixRange(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    start: float = Field(ge=0, le=604800)
    end: float = Field(gt=0, le=604800)


class MixRequest(ExportOptions):
    tracks: list[MixTrack] = Field(min_length=1, max_length=16)
    format: Literal["wav", "mp3", "m4a", "mp4"] = "wav"
    limiter: bool = True
    timelineDuration: float | None = Field(default=None, gt=0, le=604800)
    keepRanges: list[MixRange] | None = Field(default=None, min_length=1, max_length=200)
    videoMediaId: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")


class MixPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    tracks: list[MixTrack] = Field(min_length=1, max_length=16)
    limiter: bool = True
    start: float = Field(ge=0, lt=604800)
    duration: float = Field(default=10., gt=0, le=10)


class AudioMixJobManager(RenderJobManager):
    result_path = "audio-mixes"
    result_name = "voicesubsep-mix"

    def __init__(self, storage: Storage, renderer=None, *, diagnostics=None):
        super().__init__(storage, renderer or mix_audio, diagnostics=diagnostics)
        self.root = storage.root / "audio-mixes"
        self.previews = AudioMixPreviewManager(storage, diagnostics=diagnostics)

    def start(self):
        if self._thread is not None:
            raise RuntimeError("The mixer worker was already started.")
        self.storage.contained(self.root).mkdir(exist_ok=True)
        for path in self.root.glob("*/job.json"):
            if not valid_id(path.parent.name):
                continue
            try:
                record = self.storage.read_json(path)
                if record.get("id") != path.parent.name or record.get("status") not in TERMINAL | {"queued", "running"}:
                    continue
                MixRequest.model_validate({k: v for k, v in record.get("request", {}).items() if k != "hasSnapshot"})
                if record["status"] in {"queued", "running"}:
                    self._update(record, status="failed", stage="interrupted", error="The backend stopped during this mix. Start a new export.")
                if record["status"] == "completed" and not (path.parent / f"edited.{record['request']['format']}").is_file():
                    self._update(record, status="failed", stage="failed", error="The mixed file is missing.", result=None)
                self._jobs[record["id"]] = record
            except (OSError, ValueError, TypeError, AttributeError):
                continue
        self._thread = threading.Thread(target=self._work, name="voicesubsep-mixer", daemon=True)
        self._thread.start()
        try:
            self.previews.start()
        except Exception:
            super().stop()
            raise

    def stop(self):
        try:
            self.previews.stop()
        finally:
            super().stop()

    def _validate_submission_sources(self, request):
        # The shared queue does not imply a single project-original contract:
        # a mix (and its preview) identifies each track separately by SHA256.
        ids = {track["mediaId"] for track in request["tracks"]}
        if request.get("videoMediaId"):
            ids.add(request["videoMediaId"])
        validate_mix(request, {mid: self.storage.get_media(mid) for mid in ids})

    def get(self, job_id):
        with self._mutex:
            return {**super().get(job_id), "request": copy.deepcopy(self._jobs[job_id]["request"])}

    def history(self):
        with self._mutex:
            return sorted([{ "id": r["id"], "kind": "mix", "status": r["status"],
                            "createdAt": r.get("createdAt", ""), "format": r["request"]["format"],
                            "tracks": len(r["request"]["tracks"])} for r in self._jobs.values()],
                          key=lambda r: r["createdAt"], reverse=True)

    def referenced_media_ids(self):
        with self._mutex:
            result = {media_id for r in self._jobs.values() for media_id in
                    ([t["mediaId"] for t in r["request"]["tracks"]] + [r["request"].get("videoMediaId")]) if media_id}
        return result | self.previews.referenced_media_ids()

    def _run(self, job_id):
        with self._mutex:
            if job_id not in self._jobs:
                return
            record, event = self._jobs[job_id], self._cancel[job_id]
            if record["status"] != "queued" or event.is_set():
                return
            self._update(record, status="running", stage="preparing", progress=.01)
            request = record["request"]

        def progress(stage, fraction):
            with self._mutex:
                if not event.is_set() and math.isfinite(float(fraction)):
                    self._update(record, stage=str(stage)[:512], progress=max(record["progress"], min(.99, max(0., float(fraction)))))
        try:
            ids = {t["mediaId"] for t in request["tracks"]} | ({request["videoMediaId"]} if request.get("videoMediaId") else set())
            sources = {mid: self.storage.get_media(mid) for mid in ids}
            destination = self.folder(job_id) / f"edited.{request['format']}"
            if request.get("hasSnapshot"):
                snapshot = self.snapshot(job_id)
                if snapshot is None:
                    raise ValueError("Missing mix snapshot. Start a new export.")
                # A project-bound export must not silently substitute the picture
                # or accept a changed local audio file while waiting in the queue.
                for mid, (metadata, source) in sources.items():
                    if mid == request.get("videoMediaId"):
                        verify_snapshot_media(snapshot, metadata)
                    identity = {"sha256": metadata.get("sha256"), "bytes": metadata.get("bytes")}
                    verify_snapshot_source({"mediaIdentity": identity}, metadata, source, event.is_set)
            result = self.renderer(sources, destination, request=self._worker_request(record),
                                   progress=progress, cancelled=event.is_set)
            checkpoint(event.is_set)
            if not destination.is_file() or not destination.stat().st_size:
                raise RuntimeError("The mixer did not create a completed export.")
            result = {**result, "url": f"/api/{self.result_path}/{job_id}/file", "filename": f"{self.result_name}.{request['format']}"}
            with self._mutex:
                self._update(record, status="completed", stage="completed", progress=1., result=result)
        except Exception as exc:
            with self._mutex:
                if isinstance(exc, RenderCancelled):
                    self._update(record, status="cancelled", stage="cancelled")
                else:
                    if self.diagnostics:
                        self.diagnostics.exception("mixer", "failed", exc, jobId=job_id)
                    self._update(record, status="failed", stage="failed", error=(str(exc) or type(exc).__name__)[:3000])


class AudioMixPreviewManager(AudioMixJobManager):
    """Separate bounded queue; previews never appear in export history."""
    result_path = "audio-mix-previews"
    result_name = "voicesubsep-preview"

    def __init__(self, storage, renderer=None, *, diagnostics=None):
        RenderJobManager.__init__(self, storage, renderer or preview_audio, diagnostics=diagnostics)
        self.root = storage.root / "audio-mix-previews"
        self._discard = set()

    def start(self):
        if self._thread is not None:
            raise RuntimeError("The preview worker was already started.")
        root = self.storage.contained(self.root)
        root.mkdir(exist_ok=True)
        # Previews are disposable. Delete only validated, contained job folders.
        for path in root.iterdir():
            if valid_id(path.name) and path.is_dir() and not path.is_symlink():
                target = self.folder(path.name)
                if target.parent == root.resolve():
                    shutil.rmtree(target)
        self._thread = threading.Thread(target=self._work, name="voicesubsep-mix-preview", daemon=True)
        self._thread.start()

    def stop(self):
        RenderJobManager.stop(self)

    def submit(self, request):
        with self._mutex:
            terminal = [r["id"] for r in self._jobs.values() if r["status"] in TERMINAL]
            for job_id in terminal[:-3]:
                self.remove(job_id)
            return RenderJobManager.submit(self, {**request, "format": "wav"})

    def referenced_media_ids(self):
        with self._mutex:
            return {t["mediaId"] for r in self._jobs.values() if r["status"] not in TERMINAL for t in r["request"]["tracks"]}

    def remove(self, job_id):
        with self._mutex:
            RenderJobManager.remove(self, job_id)
            self._cancel.pop(job_id, None)
            self._discard.discard(job_id)

    def discard(self, job_id):
        with self._mutex:
            self.cancel(job_id)
            if self._jobs[job_id]["status"] in TERMINAL:
                self.remove(job_id)
            else:
                self._discard.add(job_id)

    def _run(self, job_id):
        try:
            super()._run(job_id)
        finally:
            with self._mutex:
                if job_id in self._discard and self._jobs[job_id]["status"] in TERMINAL:
                    self.remove(job_id)


def register_audio_mixing_routes(app: FastAPI, manager: AudioMixJobManager, storage: Storage, *, probe=probe_media):
    @app.post("/api/audio-mix-previews")
    def create_preview(request: MixPreviewRequest):
        try:
            with storage.media_lock:
                payload = request.model_dump()
                sources = {t.mediaId: storage.get_media(t.mediaId) for t in request.tracks}
                validate_preview(payload, sources)
                return {"id": manager.previews.submit(payload)}
        except FileNotFoundError as exc:
            raise HTTPException(404, "A source is missing. Reconnect the original file.") from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except OverflowError as exc:
            raise HTTPException(429, str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(503, str(exc)) from exc

    @app.get("/api/audio-mix-previews/{job_id}")
    def get_preview(job_id: str):
        try:
            return manager.previews.get(job_id)
        except KeyError as exc:
            raise HTTPException(404, "Preview not found.") from exc

    @app.delete("/api/audio-mix-previews/{job_id}")
    def discard_preview(job_id: str):
        try:
            with storage.media_lock:
                manager.previews.discard(job_id)
            return {"removed": True}
        except KeyError as exc:
            raise HTTPException(404, "Preview not found.") from exc

    @app.get("/api/audio-mix-previews/{job_id}/file")
    def preview_file(job_id: str):
        try:
            path, filename = manager.previews.file(job_id)
            return FileResponse(path, filename=filename, media_type="audio/wav")
        except (KeyError, FileNotFoundError) as exc:
            raise HTTPException(404, "Preview not found.") from exc

    @app.post("/api/audio-mixes/preflight")
    def check_mix(request: MixRequest):
        return submit_mix(request, check_only=True)

    @app.post("/api/audio-mixes")
    def create_mix(request: MixRequest):
        return submit_mix(request)

    def submit_mix(request: MixRequest, *, check_only=False):
        try:
            # Reserve references before a concurrent cache cleanup can run.
            with storage.media_lock:
                payload = request.model_dump()
                ids = {t.mediaId for t in request.tracks} | ({request.videoMediaId} if request.videoMediaId else set())
                sources = {}
                for media_id in ids:
                    metadata, path = storage.get_media(media_id)
                    sources[media_id] = ({**metadata, **probe(path)}, path)
                duration = validate_mix(payload, sources)
                # The virtual source is a 48 kHz stereo mix, optionally with
                # video from one selected source. Its clock is the project clock.
                video = sources[request.videoMediaId][0] if request.format == "mp4" else {}
                if video:
                    verify_snapshot_media(request.projectSnapshot, video)
                info = {**video, "duration": duration, "audioTracks": [{"index": 0}]}
                scratch = int(duration * 48000 * 8)
                if request.format == "mp4":
                    scratch = 2 * scratch + sources[request.videoMediaId][1].stat().st_size
                plan = preflight(info, {**payload, "audioTrack": 0, "keepRanges": payload["keepRanges"] or [
                    {"start": 0, "end": duration}]}, storage.root, mix_bytes=scratch)
                if check_only:
                    return plan
                if request.subtitleAss is not None and not plan["canBurnSubtitles"]:
                    raise ValueError("This FFmpeg installation cannot burn ASS subtitles.")
                payload["expectedKeepRanges"] = plan["keepRanges"]
                return {"id": manager.submit(payload)}
        except FileNotFoundError as exc:
            raise HTTPException(404, "A source is missing. Reconnect the original file.") from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except OverflowError as exc:
            raise HTTPException(429, str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(503, str(exc)) from exc

    @app.get("/api/audio-mixes")
    def history():
        return {"jobs": manager.history()}

    @app.get("/api/audio-mixes/{job_id}")
    def get_mix(job_id: str):
        try:
            return manager.get(job_id)
        except KeyError as exc:
            raise HTTPException(404, "Mix job not found.") from exc

    @app.delete("/api/audio-mixes/{job_id}")
    def cancel_mix(job_id: str):
        try:
            return manager.cancel(job_id)
        except KeyError as exc:
            raise HTTPException(404, "Mix job not found.") from exc

    @app.delete("/api/audio-mixes/{job_id}/history")
    def remove_mix(job_id: str):
        try:
            with storage.media_lock:
                manager.remove(job_id)
            return {"removed": True}
        except KeyError as exc:
            raise HTTPException(404, "Mix job not found.") from exc
        except PermissionError as exc:
            raise HTTPException(409, str(exc)) from exc

    @app.get("/api/audio-mixes/{job_id}/file")
    def mix_file(job_id: str):
        try:
            path, filename = manager.file(job_id)
            return FileResponse(path, filename=filename)
        except (KeyError, FileNotFoundError) as exc:
            raise HTTPException(404, "Completed mix not found.") from exc

    @app.get("/api/audio-mixes/{job_id}/snapshot")
    def mix_snapshot(job_id: str):
        try:
            return {"project": manager.snapshot(job_id)}
        except KeyError as exc:
            raise HTTPException(404, "Mix job not found.") from exc
