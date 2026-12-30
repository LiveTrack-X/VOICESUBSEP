"""Bind edits to the bytes uploaded as their original, not a file name."""
from __future__ import annotations

from contextlib import nullcontext
import hashlib
import os
from pathlib import Path
import re
from typing import BinaryIO, Callable

from .rendering import checkpoint

HASH_BLOCK_BYTES = 1024 * 1024
SOURCE_MISMATCH = "The connected media does not match this project's original. Reconnect the original before export."


def verify_snapshot_media(snapshot: dict | None, metadata: dict) -> None:
    # Old clients/projects did not persist a fingerprint. New UI explicitly
    # confirms and binds their source; old API requests remain readable.
    if snapshot is None or "mediaIdentity" not in snapshot:
        return
    identity = snapshot["mediaIdentity"]
    if (not isinstance(identity, dict) or set(identity) != {"sha256", "bytes"}
            or not isinstance(identity.get("sha256"), str)
            or not re.fullmatch(r"[a-f0-9]{64}", identity["sha256"])
            or type(identity.get("bytes")) is not int or identity["bytes"] <= 0):
        raise ValueError("Invalid saved source identity. Reconnect the original media.")
    if identity["sha256"] != metadata.get("sha256") or identity["bytes"] != metadata.get("bytes"):
        raise ValueError(SOURCE_MISMATCH)


def _signature(stat):
    return (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)


def verify_snapshot_source(snapshot: dict | None, metadata: dict, source: Path,
                           cancelled: Callable[[], bool], *, _stream: BinaryIO | None = None,
                           progress: Callable[[float], None] | None = None) -> None:
    """Recheck the cache's actual bytes just before rendering, with bounded memory.

    Upload metadata alone cannot detect a cache file changed while an export
    waited in the queue. Legacy snapshots without an identity retain their old
    policy; a bound project must match both metadata and the current source.
    """
    checkpoint(cancelled)
    verify_snapshot_media(snapshot, metadata)
    if snapshot is None or "mediaIdentity" not in snapshot:
        return
    identity = snapshot["mediaIdentity"]

    digest, size = hashlib.sha256(), 0
    path_before = source.stat()
    with (source.open("rb") if _stream is None else nullcontext(_stream)) as stream:
        before = os.fstat(stream.fileno())
        if (before.st_size != identity["bytes"]
                or (before.st_dev, before.st_ino) != (path_before.st_dev, path_before.st_ino)):
            raise ValueError(SOURCE_MISMATCH)
        while True:
            checkpoint(cancelled)
            block = stream.read(HASH_BLOCK_BYTES)
            if not block:
                break
            size += len(block)
            if size > identity["bytes"]:
                raise ValueError(SOURCE_MISMATCH)
            digest.update(block)
            if progress and size % (32 * 1024 * 1024) == 0:
                progress(size / identity["bytes"])
        checkpoint(cancelled)
        # Detect replacement or mutation during the read as well as corruption
        # present before it. The source remains read-only throughout this check.
        if _signature(before) != _signature(os.fstat(stream.fileno())):
            raise ValueError(SOURCE_MISMATCH)
    # Compare each stat API with itself: Windows Python versions can report
    # different ctime semantics through the handle and path APIs.
    if (_signature(path_before) != _signature(source.stat()) or size != identity["bytes"]
            or digest.hexdigest() != identity["sha256"]):
        raise ValueError(SOURCE_MISMATCH)
    checkpoint(cancelled)


REVIEW_MIN_BYTES = 64 * 1024 * 1024


def _deny_writers(path, flags):
    # os.fdopen/open takes ownership via the CRT descriptor. FILE_SHARE_READ
    # and FILE_SHARE_DELETE let FFmpeg read and the app evict its own copy.
    import _winapi
    import msvcrt
    handle = _winapi.CreateFile(path, _winapi.GENERIC_READ, 0x1 | 0x4, 0, _winapi.OPEN_EXISTING, 0, 0)
    try:
        return msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY | os.O_NOINHERIT)
    except BaseException:
        _winapi.CloseHandle(handle)
        raise


class ReviewSource:
    """Owned by the single speech-tool worker, never shared with exports.

    Reuse one verified file only while Windows denies writers. File identity
    and the open handle must both still match on each review. Never retain
    the user's original, a linked file, or an unprotected descriptor.
    """
    def __init__(self, media_root: Path):
        self._media_root = media_root
        self._stream = None
        self._key = None

    @property
    def held(self):
        return self._stream is not None

    def close(self):
        if self._stream is not None:
            self._stream.close()
            self._stream = self._key = None

    def verify(self, identity, metadata, source, cancelled, progress=None):
        snapshot = {"mediaIdentity": identity}
        checkpoint(cancelled)
        verify_snapshot_media(snapshot, metadata)
        current = source.stat()
        eligible = (os.name == "nt" and current.st_size >= REVIEW_MIN_BYTES
                    and current.st_nlink == 1 and current.st_ino and current.st_dev
                    and source.parent.parent == self._media_root and source.resolve() == source)
        key = (source, _signature(current), identity["bytes"], identity["sha256"])
        if eligible and self._key == key and self.held:
            pinned = os.fstat(self._stream.fileno())
            if os.path.samestat(current, pinned) and pinned.st_nlink == 1:
                checkpoint(cancelled)
                return
        self.close()
        if eligible:
            try:
                self._stream = open(source, "rb", opener=_deny_writers)
            except (ImportError, AttributeError, OSError):
                # An outstanding writer or unsupported runtime disables reuse.
                pass
        try:
            verify_snapshot_source(snapshot, metadata, source, cancelled, _stream=self._stream, progress=progress)
            if self.held:
                if _signature(source.stat()) != _signature(current):
                    raise ValueError(SOURCE_MISMATCH)
                self._key = key
        except BaseException:
            self.close()
            raise
