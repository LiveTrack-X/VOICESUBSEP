"""Stream editor uploads and own temporary spools for multipart clients.

Starlette's parser only closes incomplete spools for MultiPartException. A
disconnect, cancellation or disk error can happen before FastAPI has a FormData
object to close, so this dependency owns those files independently of parsing.
File bytes remain unbounded; the parser's spool threshold only controls when it
moves bytes from memory to a temporary file.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
import hashlib
import os
from pathlib import Path
import re
import stat
from urllib.parse import unquote

from fastapi import HTTPException, Request
from python_multipart.exceptions import MultipartParseError
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser
from starlette.requests import ClientDisconnect


def copy_desktop_media(source: Path, target: Path, size: int, modified_ms: int) -> tuple[int, str]:
    """Copy and hash a path passed by the trusted desktop main process."""
    changed = "The selected media file changed. Select it again to reconnect."
    try:
        selected = source.stat()
    except (FileNotFoundError, NotADirectoryError):
        raise HTTPException(404, "The selected media file could not be opened.") from None
    if not stat.S_ISREG(selected.st_mode):
        raise HTTPException(404, "The selected media file could not be opened.")

    def file_identity(info):
        return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns

    digest = hashlib.sha256()
    total = 0
    with source.open("rb") as original:
        before = os.fstat(original.fileno())
        # Chromium reports File.lastModified in milliseconds. Keep that exact
        # selection snapshot, with at most the sub-millisecond rounding error.
        if (not stat.S_ISREG(before.st_mode) or file_identity(before) != file_identity(selected) or before.st_size != size
                or abs(before.st_mtime_ns - modified_ms * 1_000_000) >= 1_000_000):
            raise HTTPException(409, changed)
        with target.open("xb") as output:
            for chunk in iter(lambda: original.read(1024 * 1024), b""):
                total += len(chunk)
                if total > size:
                    raise HTTPException(409, changed)
                output.write(chunk)
                digest.update(chunk)

        after = os.fstat(original.fileno())
        try:
            current = source.stat()
        except (FileNotFoundError, NotADirectoryError):
            raise HTTPException(409, changed) from None
        # Windows uses different ctime semantics for stat(path) and fstat(fd).
        # Compare each timestamp only with a snapshot read the same way.
        if (total != size or file_identity(before) != file_identity(after) or file_identity(after) != file_identity(current)
                or before.st_ctime_ns != after.st_ctime_ns or selected.st_ctime_ns != current.st_ctime_ns):
            raise HTTPException(409, changed)
    return total, digest.hexdigest()


class RawMediaUpload:
    """Read an editor's file body directly, with no intermediate spool."""

    def __init__(self, request: Request) -> None:
        name = request.headers.get("x-media-name", "")
        size = request.headers.get("x-media-size", "")
        self.expected_sha256 = request.headers.get("x-media-sha256")
        if not name or len(name) > 3072 or not re.fullmatch(r"[0-9]{1,16}", size):
            raise HTTPException(400, "Invalid streaming media upload metadata.")
        try:
            self.filename = unquote(name, encoding="utf-8", errors="strict")
        except UnicodeDecodeError:
            raise HTTPException(400, "Invalid streaming media filename.") from None
        self._size = int(size)
        if self._size > 9_007_199_254_740_991 or (
            self.expected_sha256 is not None and not re.fullmatch(r"[a-f0-9]{64}", self.expected_sha256)
        ):
            raise HTTPException(400, "Invalid streaming media upload metadata.")
        length = request.headers.get("content-length")
        if length is not None and (not re.fullmatch(r"[0-9]{1,16}", length) or int(length) != self._size):
            raise HTTPException(400, "Media upload size differs from its declaration.")
        self._stream = request.stream()
        self._received = 0
        self._pending = memoryview(b"")

    async def read(self, size: int) -> memoryview:
        if not self._pending:
            try:
                chunk = await anext(self._stream, b"")
            except ClientDisconnect:
                raise HTTPException(400, "Media upload was interrupted.") from None
            self._received += len(chunk)
            if self._received > self._size or (not chunk and self._received != self._size):
                raise HTTPException(400, "Media upload size differs from its declaration.")
            self._pending = memoryview(chunk)
        result = self._pending[:size]
        self._pending = self._pending[size:]
        return result

    async def close(self) -> None:
        self._pending = memoryview(b"")
        await self._stream.aclose()


class _MediaParser(MultiPartParser):
    completed = False

    def on_end(self) -> None:
        self.completed = True
        super().on_end()

    def close_spools(self) -> None:
        # Deliberately synchronous: an already-cancelled task must not skip
        # cleanup at an await. At most one local spool exists for this route.
        # The list also contains files from an unfinished multipart part.
        for spool in self._files_to_close_on_error:
            try:
                spool.close()
            except OSError:
                # Continue cleanup without masking the original parse/cancel
                # error. TemporaryFile.close releases its handle even if its
                # buffered flush failed (for example on a full disk).
                pass


async def uploaded_media(request: Request) -> AsyncIterator[UploadFile | RawMediaUpload]:
    """Yield the raw stream or the sole ``file`` part from an older client."""
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type == "application/octet-stream":
        yield RawMediaUpload(request)
        return
    if content_type != "multipart/form-data":
        raise HTTPException(415, "Choose a streaming or multipart audio or video upload.")

    parser = _MediaParser(request.headers, request.stream(), max_files=1, max_fields=0)
    try:
        try:
            form = await parser.parse()
        except OSError:
            raise HTTPException(
                507,
                "The media could not be saved. Check available disk space and temporary directory permissions.",
            ) from None
        except (MultiPartException, MultipartParseError):
            raise HTTPException(400, "Invalid multipart media upload.") from None
        except ClientDisconnect:
            raise HTTPException(400, "Media upload was interrupted.") from None

        if not parser.completed:
            raise HTTPException(400, "The multipart media upload is incomplete.")
        items = form.multi_items()
        if len(items) != 1 or items[0][0] != "file" or not isinstance(items[0][1], UploadFile):
            raise HTTPException(422, "Provide one audio or video file in the file field.")
        yield items[0][1]
    finally:
        parser.close_spools()
