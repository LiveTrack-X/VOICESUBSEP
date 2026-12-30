"""Loopback API for local media and real inference jobs.

Launch with: uvicorn voicesubsep.app:app --host 127.0.0.1 --port 8787
"""

from __future__ import annotations

import mimetypes
import hashlib
import os
import secrets
import shutil
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Any, Awaitable, Callable, Literal

from fastapi import Depends, FastAPI, HTTPException, Path as ApiPath, Query, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from starlette.concurrency import run_in_threadpool
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.exceptions import HTTPException as StarletteHTTPException

from .diagnostics import Diagnostics
from .cloud_credentials import ProviderCredentials
from .cloud_asr import ASR_MODELS, COHERE_LANGUAGES
from .audio_mix_api import AudioMixJobManager, register_audio_mixing_routes
from .jobs import Analyzer, JobManager
from .live import LiveManager
from .live_api import register_live_routes
from .media import MEDIA_EXTENSIONS, clean_name, probe_media
from .media_cache import MediaCache
from .media_upload import RawMediaUpload, copy_desktop_media, uploaded_media
from .waveform import Waveforms
from .render_jobs import Renderer, RenderJobManager
from .rendering import preflight
from .export_options import ExportOptions, KeepRange
from .media_identity import verify_snapshot_media
from .storage import ID_PATTERN, Storage, new_id
from .speech_tools import SpeechToolsManager
from .speech_tools_api import register_speech_tool_routes
from .vst_api import PreprocessingRequest, PreviewManager, router as vst_router, validate_available_preprocessing
from .vst_editor import EditorManager

DEFAULT_ORIGINS = {
    f"http://{host}:{port}"
    for host in ("127.0.0.1", "localhost", "[::1]")
    for port in (5173, 4173, 8787)
}
Identifier = Annotated[str, ApiPath(pattern=ID_PATTERN)]


class RequestSizeLimit:
    """Bound control requests while media files stream separately."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("method") not in {"POST", "PUT", "PATCH"}:
            return await self.app(scope, receive, send)
        # Source files have no app-defined size ceiling. Media intake validates
        # streamed sizes and retains the multipart field/count protections.
        if scope.get("path") == "/api/media":
            return await self.app(scope, receive, send)
        path = scope.get("path")
        with_subtitles = (path in {"/api/renders", "/api/audio-mixes"}
                          and (b"x-render-subtitles", b"ass") in scope.get("headers", ()))
        limit = (32 * 1024**2 if with_subtitles
                 else 8 * 1024**2 + 64 * 1024 if path in {"/api/renders", "/api/audio-mixes",
                                                           "/api/renders/preflight", "/api/audio-mixes/preflight"}
                 else 2 * 1024**2 if path in {"/api/jobs", "/api/vst/previews", "/api/vst/editors"}
                 else 64 * 1024)
        received = 0
        exceeded = False

        async def bounded_receive():
            nonlocal received, exceeded
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    exceeded = True
                    raise StarletteHTTPException(413, "Request body exceeds the configured size limit.")
            return message

        async def bounded_send(message):
            if exceeded and message["type"] == "http.response.start":
                message["status"] = 413
            await send(message)

        await self.app(scope, bounded_receive, bounded_send)


class TrackSpeaker(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    audioTrack: int = Field(ge=0, le=4096)
    speakerId: str = Field(min_length=1, max_length=128, pattern=r"^[a-zA-Z0-9_.-]+$")
    name: str = Field(min_length=1, max_length=80)
    color: str = Field(pattern=r"^#[a-fA-F0-9]{6}$")


class CacheCleanupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    mediaIds: list[Annotated[str, Field(pattern=ID_PATTERN)]] = Field(min_length=1, max_length=1000)


class PrioritizeJobRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    cancelRunning: bool = False
    forceRunning: bool = False
    expectedRunningJobId: str | None = Field(default=None, pattern=ID_PATTERN)

    @model_validator(mode="after")
    def require_reviewed_blocker(self):
        if self.forceRunning and not self.cancelRunning:
            raise ValueError("Force stop requires confirmed cancellation of the running analysis.")
        if self.cancelRunning and self.expectedRunningJobId is None:
            raise ValueError("Confirm the currently running analysis before requesting cancellation.")
        return self


class ForceCancelJobRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class JobRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    mediaId: str = Field(pattern=ID_PATTERN)
    mode: Literal["standard", "overlap"] = "standard"
    speakerCount: int = Field(ge=1, le=4)
    audioTrack: int = Field(ge=0, le=4096)
    whisperModel: Literal["tiny", "base", "small", "medium", "large-v3", "large-v3-turbo", "turbo"] = "large-v3"
    language: str = Field(default="auto", pattern=r"^(?:auto|[a-z]{2,3})$")
    device: Literal["cpu", "cuda"] = "cuda"
    diarization: bool = True
    speakerBoundaryMs: int = Field(default=500, ge=0, le=800)
    preprocessing: PreprocessingRequest | None = None
    projectId: str | None = Field(default=None, min_length=1, max_length=128)
    projectName: str = Field(default="", max_length=200)
    trackSpeakers: list[TrackSpeaker] | None = Field(default=None, min_length=1, max_length=8)
    asrProvider: Literal["local", "groq", "xai", "gemini", "cohere"] = "local"
    providerModel: str | None = Field(default=None, max_length=80)
    cloudConsent: bool = False
    localAsrEngine: Literal["whisper", "qwen", "cohere"] = "whisper"
    qwenModel: Literal["0.6b", "1.7b"] = "1.7b"
    cohereModel: Literal["nano", "full"] = "nano"
    diarizationProvider: Literal["nemotron", "deepgram"] = "nemotron"
    diarizationConsent: bool = False
    vocabulary: list[str] = Field(default_factory=list, max_length=50)

    @field_validator("vocabulary", mode="before")
    @classmethod
    def bounded_vocabulary(cls, value):
        from .vocabulary import validate_vocabulary
        return validate_vocabulary(value)

    @model_validator(mode="after")
    def unique_tracks(self):
        from .vocabulary import vocabulary_for_provider
        vocabulary_for_provider(self.vocabulary, self.asrProvider, self.providerModel)
        if self.asrProvider != "local":
            if not self.cloudConsent:
                raise ValueError("Confirm audio upload to the selected cloud provider for this analysis.")
            if self.providerModel not in ASR_MODELS[self.asrProvider]:
                raise ValueError("Choose a supported model for the selected cloud provider.")
            if self.trackSpeakers:
                raise ValueError("Cloud analysis currently supports one selected audio track. Use local ASR for isolated speaker tracks.")
            if self.asrProvider == "groq" and self.language != "auto" and len(self.language) != 2:
                raise ValueError("Groq requires AUTO or a two-letter language code.")
            if self.asrProvider == "gemini" and self.language not in {"auto", "ko", "en", "ja", "zh", "es"}:
                raise ValueError("Gemini language hints support AUTO, Korean, English, Japanese, Chinese or Spanish.")
            if self.asrProvider == "cohere" and self.language not in COHERE_LANGUAGES:
                raise ValueError("Choose a language supported by Cohere Transcribe 2 or AUTO.")
        elif self.providerModel is not None:
            raise ValueError("A cloud model cannot be used with local analysis.")
        if self.asrProvider == "local" and self.localAsrEngine == "qwen" and self.language not in {"auto", "zh", "en", "yue", "fr", "de", "it", "ja", "ko", "pt", "ru", "es"}:
            raise ValueError("Choose a language supported by Qwen word alignment, or AUTO.")
        if self.asrProvider == "local" and self.localAsrEngine == "cohere" and self.language not in COHERE_LANGUAGES:
            raise ValueError("Choose a language supported by Cohere Transcribe 2 or AUTO.")
        if self.diarization and self.diarizationProvider == "deepgram":
            from .cloud_diarization import LANGUAGES
            if self.language != "auto" and self.language not in LANGUAGES:
                raise ValueError("Deepgram speaker diarization requires AUTO or a supported language.")
            if not self.diarizationConsent:
                raise ValueError("Confirm the separate Deepgram audio upload and API usage for speaker diarization.")
            if self.trackSpeakers:
                raise ValueError("Cloud diarization cannot be combined with isolated speaker track mapping.")
        if self.trackSpeakers:
            if len({item.audioTrack for item in self.trackSpeakers}) != len(self.trackSpeakers):
                raise ValueError("Select each source track only once.")
            identities = {}
            for item in self.trackSpeakers:
                if not item.name.strip():
                    raise ValueError("Choose a speaker name for every track.")
                if item.speakerId in identities and identities[item.speakerId] != (item.name, item.color):
                    raise ValueError("A speaker must have consistent name and color across tracks.")
                identities[item.speakerId] = (item.name, item.color)
        return self

    @field_validator("whisperModel")
    @classmethod
    def canonical_model(cls, value: str) -> str:
        return "large-v3-turbo" if value == "turbo" else value


class ProviderCredentialRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    provider: Literal["groq", "xai", "gemini", "cohere", "deepgram"]
    key: str = Field(min_length=12, max_length=512, repr=False)


class RenderRequest(ExportOptions):
    previewProxy: bool = False
    mediaId: str = Field(pattern=ID_PATTERN)
    keepRanges: list[KeepRange] = Field(min_length=1, max_length=200)
    format: Literal["mp4", "wav", "mp3", "m4a"]
    audioTrack: int = Field(ge=0, le=4096)
    vocalModel: str | None = Field(default=None, min_length=1, max_length=64)
    projectId: str | None = Field(default=None, min_length=1, max_length=128)
    projectName: str = Field(default="", max_length=200)


class DesktopMediaImport(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    path: str = Field(min_length=1, max_length=32_767)
    size: int = Field(ge=0, le=9_007_199_254_740_991)
    lastModified: int = Field(ge=-8_640_000_000_000_000, le=8_640_000_000_000_000)


def create_app(
    *, data_dir: Path | None = None, analyzer: Analyzer | None = None,
    probe: Callable[[Path], dict[str, Any]] | None = None,
    allowed_origins: set[str] | None = None,
    renderer: Renderer | None = None,
    live_engine_factory: Callable | None = None,
    speech_tool_runner: Callable | None = None,
    desktop_token: str = "",
) -> FastAPI:
    root = data_dir or Path(os.environ.get("VOICESUBSEP_DATA_DIR", str(Path(__file__).resolve().parents[2] / "data")))
    # VOICESUBSEP_MAX_UPLOAD_BYTES is retired and intentionally ignored. Actual
    # filesystem capacity and media validity still constrain source uploads.
    storage = Storage(root)
    diagnostics = Diagnostics(storage, "0.5.1")
    provider_credentials = ProviderCredentials()
    jobs = JobManager(storage, analyzer, diagnostics=diagnostics, provider_credentials=provider_credentials)
    live = LiveManager(storage, live_engine_factory)
    renders = RenderJobManager(storage, renderer, diagnostics=diagnostics)
    vst_previews = PreviewManager(storage, diagnostics=diagnostics)
    vst_editors = EditorManager(diagnostics=diagnostics)
    mixer = AudioMixJobManager(storage, diagnostics=diagnostics)
    waveforms = Waveforms(storage)
    speech_tools = SpeechToolsManager(storage, speech_tool_runner)
    cache = MediaCache(storage, lambda: jobs.referenced_media_ids() | renders.referenced_media_ids() | vst_previews.referenced_media_ids() | waveforms.referenced_media_ids() | mixer.referenced_media_ids() | speech_tools.referenced_media_ids())
    inspect_media = probe or probe_media
    origins = set(allowed_origins) if allowed_origins is not None else DEFAULT_ORIGINS

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        jobs.start()
        try:
            speech_tools.start()
            renders.start()
            try:
                vst_previews.start()
                mixer.start()
                try:
                    vst_editors.start()
                    try:
                        live.start()
                        try:
                            yield
                        finally:
                            await run_in_threadpool(live.stop)
                    finally:
                        await run_in_threadpool(vst_editors.stop)
                finally:
                    await run_in_threadpool(mixer.stop)
            finally:
                try:
                    await run_in_threadpool(vst_previews.stop)
                finally:
                    await run_in_threadpool(renders.stop)
        finally:
            try:
                await run_in_threadpool(speech_tools.stop)
            finally:
                provider_credentials.clear()
                await run_in_threadpool(jobs.stop)

    application = FastAPI(title="VOICESUBSEP", version="0.5.1", lifespan=lifespan)
    application.state.storage = storage
    application.state.jobs = jobs
    application.state.live = live
    application.state.renders = renders
    application.state.vst_previews = vst_previews
    application.state.vst_editors = vst_editors
    application.state.audio_mixes = mixer
    application.state.diagnostics = diagnostics
    application.state.media_cache = cache
    application.state.provider_credentials = provider_credentials
    application.state.speech_tools = speech_tools
    @application.exception_handler(RequestValidationError)
    async def validation_error(_request: Request, exc: RequestValidationError):
        if _request.url.path.startswith("/api/provider-credentials"):
            return JSONResponse({"detail": "Invalid provider credential request."}, status_code=422)
        # JSON's non-standard NaN/Infinity inputs must yield 422 rather than
        # crashing JSONResponse while echoing the invalid value back.
        return JSONResponse({"detail": [{key: error[key] for key in ("loc", "msg", "type")}
                                        for error in exc.errors()]}, status_code=422)

    application.add_middleware(RequestSizeLimit)
    application.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "[::1]"])
    application.add_middleware(CORSMiddleware, allow_origins=sorted(origins),
                               allow_methods=["GET", "POST", "DELETE"],
                               allow_headers=["Content-Type", "Range", "X-Media-Name", "X-Media-Size", "X-Media-SHA256",
                                              "X-Render-Subtitles"],
                               expose_headers=["Accept-Ranges", "Content-Range", "Content-Length"])

    @application.middleware("http")
    async def local_requests(request: Request, call_next):
        origin = request.headers.get("origin")
        if origin is not None and origin not in origins:
            return JSONResponse({"detail": "Only the local VOICESUBSEP editor may access this API."}, status_code=403)
        if request.headers.get("sec-fetch-site") == "cross-site" and origin not in origins:
            return JSONResponse({"detail": "Cross-site requests are not allowed."}, status_code=403)
        if request.method == "POST" and request.url.path == "/api/media":
            size = request.headers.get("content-length")
            if size is not None:
                try:
                    if int(size) < 0:
                        return JSONResponse({"detail": "Invalid Content-Length."}, status_code=400)
                except ValueError:
                    return JSONResponse({"detail": "Invalid Content-Length."}, status_code=400)
        try:
            response = await call_next(request)
        except Exception as error:
            route = getattr(request.scope.get("route"), "path", "")
            diagnostics.exception("api", "unexpected_error", error,
                                  method=request.method, route=route)
            response = JSONResponse({"detail": "An unexpected local API error occurred. See the diagnostic log."}, status_code=500)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers.setdefault("Cache-Control", "no-store")
        return response

    @application.get("/api/diagnostics")
    def diagnostic_export():
        return JSONResponse(diagnostics.export(), headers={"Cache-Control": "no-store"})

    @application.get("/api/provider-credentials")
    def provider_status():
        return provider_credentials.status()

    @application.post("/api/provider-credentials")
    def set_provider_credential(request: ProviderCredentialRequest):
        try:
            provider_credentials.set_provider_key(request.provider, request.key)
        except ValueError:
            raise HTTPException(400, "Invalid provider credential request.") from None
        return provider_credentials.status()

    @application.delete("/api/provider-credentials/{provider}")
    def remove_provider_credential(provider: Literal["groq", "xai", "gemini", "cohere", "deepgram"]):
        provider_credentials.clear(provider)
        return provider_credentials.status()

    @application.get("/api/ready")
    def ready():
        # Process identity/liveness for the desktop launcher. Full dependency
        # inspection may take tens of seconds on the first cold import.
        return {"app": "voicesubsep", "status": "ok"}

    @application.get("/api/cache")
    def cache_usage():
        return cache.summary()

    @application.post("/api/cache/cleanup")
    def cleanup_cache(request: CacheCleanupRequest):
        return cache.cleanup(request.mediaIds)

    @application.delete("/api/media/{media_id}")
    def remove_cached_media(media_id: Identifier):
        try:
            cache.remove(media_id)
            return {"removed": media_id}
        except PermissionError as exc:
            raise HTTPException(409, str(exc)) from exc
        except (ValueError, FileNotFoundError):
            raise HTTPException(404, "Media was not found.")

    @application.get("/api/history")
    def history():
        rows = jobs.history() + renders.history()
        for row in rows:
            try:
                info, _ = storage.get_media(row["mediaId"])
                row["mediaName"] = info["name"]
            except (ValueError, OSError, TypeError):
                row["mediaName"] = ""
        return {"items": sorted(rows, key=lambda row: row["createdAt"], reverse=True)}

    @application.delete("/api/history/{kind}/{job_id}")
    def remove_history(kind: Literal["analysis", "render"], job_id: Identifier):
        manager = jobs if kind == "analysis" else renders
        try:
            with storage.media_lock:
                manager.remove(job_id)
            return {"removed": job_id}
        except KeyError:
            raise HTTPException(404, "Job was not found.")
        except PermissionError as exc:
            raise HTTPException(409, str(exc)) from exc

    @application.get("/api/health")
    def health():
        from .gpu_runtime import probe_gpu
        from .cohere_local import status as cohere_status

        gpu = probe_gpu()
        detail = None
        try:
            from .inference import capability_report

            report = capability_report()
            engines = report["engines"]
            issues = report["engineIssues"]
        except (ImportError, RuntimeError) as exc:
            engines = {"whisper": False, "nemotron": False}
            detail = str(exc)
            issues = {"whisper": detail, "nemotron": detail}
        cohere_available, cohere_models, cohere_issue = cohere_status()
        result = {"app": "voicesubsep", "status": "ok", "ffmpeg": shutil.which("ffmpeg") is not None,
                  "ffprobe": shutil.which("ffprobe") is not None,
                  "engines": {"whisper": bool(engines.get("whisper")), "nemotron": bool(engines.get("nemotron")),
                              "qwen": bool(engines.get("qwen")), "cohere": cohere_available},
                  "engineIssues": {**issues, "cohere": cohere_issue}, "cohereModels": cohere_models,
                  "gpu": gpu,
                  "defaults": {"device": "cuda" if gpu["available"] else "cpu", "whisperModel": "large-v3",
                               "computeType": "float16" if gpu["available"] else "int8"}}
        if detail:
            result["detail"] = detail
        return result

    async def save_media(filename: str | None, transfer: Callable[[Path], Awaitable[tuple[int, str]]], *, timed=False):
        folder = None
        try:
            name = clean_name(filename)
            extension = Path(name).suffix.lower()
            if extension not in MEDIA_EXTENSIONS:
                raise HTTPException(415, "Choose a supported audio or video file.")
            media_id = new_id()
            folder = storage.media_dir(media_id)
            folder.mkdir(parents=True, exist_ok=False)
            stored_name = f"source{extension}"
            path = storage.contained(folder / stored_name)
            started = time.monotonic()
            total, sha256 = await transfer(path)
            copied = time.monotonic()
            if total == 0:
                raise HTTPException(422, "The selected media file is empty.")
            info = await run_in_threadpool(inspect_media, path)
            inspected = time.monotonic()
            metadata = {"id": media_id, "name": name, **info, "url": f"/api/media/{media_id}/file",
                        "storedName": stored_name, "bytes": total, "sha256": sha256}
            metadata = await run_in_threadpool(cache.commit, folder, metadata)
            folder = None
            if timed:
                timings = (f"copy;dur={(copied-started)*1000:.1f}, probe;dur={(inspected-copied)*1000:.1f}, "
                           f"commit;dur={(time.monotonic()-inspected)*1000:.1f}")
                return JSONResponse(metadata, status_code=201, headers={"Server-Timing": timings})
            return metadata
        except RuntimeError as exc:
            raise HTTPException(503, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except OSError as exc:
            raise HTTPException(507, "The media could not be saved. Check available disk space and data directory permissions.") from exc
        finally:
            if folder is not None and folder.exists():
                shutil.rmtree(storage.contained(folder))

    @application.post("/api/media", status_code=201)
    async def upload_media(file: UploadFile | RawMediaUpload = Depends(uploaded_media)):
        async def transfer(path: Path) -> tuple[int, str]:
            total = 0
            digest = hashlib.sha256()
            with path.open("xb") as output:
                while chunk := await file.read(1024 * 1024):
                    total += len(chunk)
                    if isinstance(file, RawMediaUpload):
                        await run_in_threadpool(output.write, chunk)
                    else:
                        output.write(chunk)
                    digest.update(chunk)
            sha256 = digest.hexdigest()
            if isinstance(file, RawMediaUpload) and file.expected_sha256 and sha256 != file.expected_sha256:
                raise HTTPException(409, "Media content changed before it could be connected.")
            return total, sha256

        try:
            return await save_media(file.filename, transfer)
        finally:
            await file.close()

    if desktop_token:
        @application.get("/api/desktop/media/{media_id}/verify")
        def verify_desktop_media(media_id: Identifier, request: Request):
            supplied = request.headers.get("x-voicesubsep-token", "")
            if not secrets.compare_digest(supplied.encode("utf-8"), desktop_token.encode("utf-8")):
                raise HTTPException(403, "Desktop session authorization required.")
            return StreamingResponse(cache.verify_stream(media_id), media_type="application/x-ndjson",
                                     headers={"Cache-Control": "no-store"})

        @application.post("/api/desktop/media/import", status_code=201)
        async def import_desktop_media(request: Request):
            supplied = request.headers.get("x-voicesubsep-token", "")
            if not secrets.compare_digest(supplied.encode("utf-8"), desktop_token.encode("utf-8")):
                raise HTTPException(403, "Desktop session authorization required.")
            try:
                selected = DesktopMediaImport.model_validate(await request.json())
                source = Path(selected.path)
                if not source.is_absolute():
                    raise ValueError("Invalid local file selection.")
            except ValueError:
                raise HTTPException(422, "Invalid local file selection.") from None

            async def transfer(path: Path) -> tuple[int, str]:
                return await run_in_threadpool(copy_desktop_media, source, path, selected.size, selected.lastModified)

            return await save_media(source.name, transfer, timed=True)

    @application.get("/api/media/{media_id}/file")
    def media_file(media_id: Identifier):
        try:
            metadata, source = storage.get_media(media_id)
        except (ValueError, FileNotFoundError, OSError):
            raise HTTPException(404, "Media was not found.")
        return FileResponse(source, media_type=mimetypes.guess_type(metadata["name"])[0] or "application/octet-stream",
                            filename=metadata["name"], content_disposition_type="inline", headers={"Cache-Control": "private, no-store"})

    @application.get("/api/media/{media_id}")
    def media_metadata(media_id: Identifier):
        try:
            metadata, _ = storage.get_media(media_id)
            return cache.public(metadata)
        except (ValueError, FileNotFoundError, OSError):
            raise HTTPException(404, "Media was not found.")

    @application.get("/api/media/{media_id}/waveform")
    def media_waveform(media_id: Identifier, audioTrack: int = Query(ge=0, le=4096),
                       points: int = Query(default=2000, ge=128, le=4000),
                       preview: bool = False, viewport: bool = False,
                       start: float | None = Query(default=None, ge=0),
                       end: float | None = Query(default=None, gt=0)):
        try:
            return waveforms.get(media_id, audioTrack, points, start=start, end=end, preview=preview, viewport=viewport)
        except FileNotFoundError:
            raise HTTPException(404, "Media was not found.")
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except OverflowError as exc:
            raise HTTPException(429, str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(503, str(exc)) from exc

    @application.post("/api/jobs", status_code=202)
    def create_job(request: JobRequest):
        with storage.media_lock:
            try:
                speech_tools.require_idle()
            except PermissionError as exc:
                raise HTTPException(409, str(exc)) from None
            except RuntimeError as exc:
                raise HTTPException(503, str(exc)) from None
            if live.busy():
                raise HTTPException(409, "라이브 세션이 종료된 뒤 파일 분석을 시작하세요.")
            return submit_job(request)

    def submit_job(request: JobRequest):
        if request.asrProvider == "local" and request.localAsrEngine == "cohere":
            from .cohere_local import require_model
            try:
                require_model(request.cohereModel)
            except RuntimeError as exc:
                raise HTTPException(422, str(exc)) from None
        if request.diarization and request.diarizationProvider == "deepgram":
            try:
                provider_credentials.get_provider_key("deepgram")
            except ValueError:
                raise HTTPException(400, "Register the Deepgram API key before speaker diarization.") from None
        if request.asrProvider != "local":
            try:
                provider_credentials.get_provider_key(request.asrProvider)
            except ValueError:
                raise HTTPException(400, "Register the selected provider API key before analysis.") from None
        try:
            metadata, _ = storage.get_media(request.mediaId)
        except (ValueError, FileNotFoundError, OSError):
            raise HTTPException(404, "Upload or re-link the source media before analysis.")
        if request.audioTrack not in {track["index"] for track in metadata["audioTracks"]}:
            raise HTTPException(422, "Select an audio track that exists in this recording.")
        if request.diarization and request.diarizationProvider == "deepgram" and metadata["duration"] > 7200:
            raise HTTPException(422, "Deepgram speaker diarization supports up to 2 hours in this app. Choose local Nemotron.")
        if request.trackSpeakers and any(item.audioTrack not in {track["index"] for track in metadata["audioTracks"]} for item in request.trackSpeakers):
            raise HTTPException(422, "Every mapped track must exist in this recording.")
        payload = request.model_dump(exclude_none=True)
        if request.preprocessing is not None:
            try:
                validate_available_preprocessing(payload["preprocessing"])
            except (ValueError, OSError, RuntimeError) as exc:
                raise HTTPException(422, str(exc)[:2000]) from exc
        try:
            return {"id": jobs.submit(payload)}
        except OverflowError as exc:
            raise HTTPException(429, str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(503, str(exc)) from exc

    @application.get("/api/jobs/{job_id}")
    def get_job(job_id: Identifier):
        try:
            return jobs.get(job_id)
        except KeyError:
            raise HTTPException(404, "Analysis job was not found.")

    @application.delete("/api/jobs/{job_id}")
    def cancel_job(job_id: Identifier):
        try:
            return jobs.cancel(job_id)
        except KeyError:
            raise HTTPException(404, "Analysis job was not found.")

    @application.post("/api/jobs/{job_id}/prioritize")
    def prioritize_job(job_id: Identifier, request: PrioritizeJobRequest):
        try:
            return jobs.prioritize(job_id, cancel_running=request.cancelRunning, expected_running_job_id=request.expectedRunningJobId,
                                   force_running=request.forceRunning)
        except KeyError:
            raise HTTPException(404, "Analysis job was not found.")
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(503, str(exc)) from exc

    @application.post("/api/jobs/{job_id}/force-cancel")
    def force_cancel_job(job_id: Identifier, request: ForceCancelJobRequest):
        try:
            return jobs.force_cancel(job_id)
        except KeyError:
            raise HTTPException(404, "Analysis job was not found.")
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc

    @application.post("/api/renders/preflight")
    def check_render(request: RenderRequest):
        with storage.media_lock:
            return submit_render(request, check_only=True)

    @application.post("/api/renders", status_code=202)
    def create_render(request: RenderRequest):
        with storage.media_lock:
            return submit_render(request)

    def submit_render(request: RenderRequest, *, check_only=False):
        try:
            metadata, source = storage.get_media(request.mediaId)
        except (ValueError, FileNotFoundError, OSError):
            raise HTTPException(404, "Upload or re-link the source media before export.")
        try:
            payload = request.model_dump()
            # Probe the actual file, including older uploads whose metadata did
            # not include video presence, instead of trusting client durations.
            info = inspect_media(source)
            verify_snapshot_media(request.projectSnapshot, metadata)
            if request.previewProxy and (request.format != "mp4" or request.resolution != "720p"
                    or request.subtitleAss is not None or request.projectSnapshot is not None
                    or request.vocalModel is not None or request.normalizeAudio or request.cutFadeMs
                    or len(request.keepRanges) != 1 or request.keepRanges[0].start != 0
                    or abs(request.keepRanges[0].end - info["duration"]) > .15):
                raise ValueError("Preview requires one full-length, unmodified 720p video.")
            plan = preflight(info, payload, storage.root)
            if check_only:
                return plan
            if request.subtitleAss is not None and not plan["canBurnSubtitles"]:
                raise ValueError("This FFmpeg installation cannot burn ASS subtitles.")
            payload["expectedKeepRanges"] = plan["keepRanges"]
            return {"id": renders.submit(payload)}
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except OverflowError as exc:
            raise HTTPException(429, str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(503, str(exc)) from exc

    @application.get("/api/renders/{render_id}")
    def get_render(render_id: Identifier):
        try:
            return renders.get(render_id)
        except KeyError:
            raise HTTPException(404, "Export job was not found.")

    @application.get("/api/renders/{render_id}/snapshot")
    def render_snapshot(render_id: Identifier):
        try:
            return {"project": renders.snapshot(render_id)}
        except KeyError:
            raise HTTPException(404, "Export job was not found.")

    @application.delete("/api/renders/{render_id}")
    def cancel_render(render_id: Identifier):
        try:
            return renders.cancel(render_id)
        except KeyError:
            raise HTTPException(404, "Export job was not found.")

    @application.get("/api/renders/{render_id}/file")
    def render_file(render_id: Identifier):
        try:
            path, filename = renders.file(render_id)
        except (KeyError, ValueError, FileNotFoundError, OSError):
            raise HTTPException(404, "A completed export was not found.")
        return FileResponse(path, media_type=mimetypes.guess_type(filename)[0] or "application/octet-stream",
                            filename=filename, headers={"Cache-Control": "private, no-store"})

    application.include_router(vst_router)
    register_audio_mixing_routes(application, mixer, storage, probe=inspect_media)
    register_live_routes(application, live, storage, jobs, speech_tools)
    register_speech_tool_routes(application, speech_tools, storage, jobs, live)
    return application


app = create_app()
