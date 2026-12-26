"""Content-addressed reuse and explicit cleanup of application-owned media."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import shutil

from .storage import Storage, valid_id


def signature(path: Path) -> list[int]:
    stat = path.stat()
    return [stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns]


class CacheEntryProtected(PermissionError):
    """A live or retained job owns this source (distinct from disk permissions)."""


class MediaCache:
    def __init__(self, storage: Storage, protected):
        self.storage, self.protected = storage, protected

    def verify_stream(self, media_id: str):
        """Hash in the storage process. Yield control between blocks for disconnects."""
        try:
            with self.storage.media_lock:
                metadata, path = self.storage.get_media(media_id)
                before = path.stat()
            digest = hashlib.sha256()
            size = 0
            with path.open("rb") as source:
                if not os.path.samestat(before, os.fstat(source.fileno())):
                    yield b'{"status":"changed"}\n'
                    return
                while block := source.read(4 * 1024 * 1024):
                    size += len(block)
                    digest.update(block)
                    yield json.dumps({"progress": size}).encode() + b"\n"
            with self.storage.media_lock:
                current, current_path = self.storage.get_media(media_id)
                after = current_path.stat()
                stable = (current == metadata and current_path == path and os.path.samestat(before, after)
                          and before.st_mtime_ns == after.st_mtime_ns and before.st_size == size == after.st_size)
                if not stable:
                    result = {"status": "changed"}
                elif metadata.get("bytes") != size or metadata.get("sha256") != digest.hexdigest():
                    # Even a same-size substitution with preserved timestamps must
                    # not be reused by commit() on the subsequent upload.
                    metadata.pop("fileSignature", None)
                    self.storage.write_json(path.parent / "metadata.json", metadata)
                    result = {"status": "corrupt"}
                else:
                    result = {"status": "ready", "media": self.public(metadata)}
        except FileNotFoundError:
            result = {"status": "missing"}
        except (OSError, ValueError):
            result = {"status": "unavailable"}
        yield json.dumps(result).encode() + b"\n"

    def entries(self):
        for folder in self.storage.media.iterdir():
            if not valid_id(folder.name) or folder.is_symlink() or getattr(folder, "is_junction", lambda: False)():
                continue
            try:
                metadata, source = self.storage.get_media(folder.name)
                if metadata.get("id") != folder.name or source.is_symlink() or source.parent != folder.resolve():
                    continue
                yield metadata, source
            except (OSError, ValueError, TypeError):
                continue

    def commit(self, folder: Path, metadata: dict) -> dict:
        """The caller streamed SHA-256 while uploading; never dedupe by filename."""
        source = folder / metadata["storedName"]
        with self.storage.media_lock:
            for saved, existing in self.entries():
                if (saved.get("sha256") not in {None, metadata["sha256"]}
                        or existing.stat().st_size != metadata["bytes"]):
                    continue
                # A changed file cannot inherit the old content identity. Older
                # entries without a signature are verified before reuse.
                if not saved.get("sha256") or saved.get("fileSignature") != signature(existing):
                    before = signature(existing)
                    digest = hashlib.sha256()
                    with existing.open("rb") as stream:
                        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                            digest.update(chunk)
                    if digest.hexdigest() != metadata["sha256"] or before != signature(existing):
                        continue
                    saved["sha256"] = metadata["sha256"]
                    saved["bytes"] = metadata["bytes"]
                    saved["fileSignature"] = signature(existing)
                    self.storage.write_json(existing.parent / "metadata.json", saved)
                shutil.rmtree(self.storage.contained(folder))
                return self.public(saved)
            metadata["fileSignature"] = signature(source)
            self.storage.write_json(folder / "metadata.json", metadata)
            return self.public(metadata)

    @staticmethod
    def public(metadata):
        return {key: value for key, value in metadata.items() if key not in {"storedName", "fileSignature"}}

    def summary(self):
        with self.storage.media_lock:
            protected = self.protected()
            items = [{"id": info["id"], "name": info["name"], "bytes": path.stat().st_size,
                      "duration": info["duration"], "protected": info["id"] in protected}
                     for info, path in self.entries()]
            return {"items": items, "bytes": sum(item["bytes"] for item in items),
                    "reclaimableBytes": sum(item["bytes"] for item in items if not item["protected"]),
                    "freeBytes": shutil.disk_usage(self.storage.root).free}

    def remove(self, media_id: str):
        with self.storage.media_lock:
            if media_id in self.protected():
                raise CacheEntryProtected("This source is retained by a job or preview. Remove finished job history first.")
            folder = self.storage.media / media_id
            if (not valid_id(media_id) or folder.is_symlink() or getattr(folder, "is_junction", lambda: False)()
                    or self.storage.media.is_symlink() or getattr(self.storage.media, "is_junction", lambda: False)()):
                raise ValueError("Invalid cache entry.")
            metadata, source = self.storage.get_media(media_id)
            if metadata.get("id") != media_id:
                raise ValueError("Invalid cache entry.")
            target = self.storage.contained(folder)
            if target.parent != self.storage.media.resolve():
                raise ValueError("Invalid cache directory.")
            size = source.stat().st_size
            shutil.rmtree(target)
            return size

    def cleanup(self, media_ids: list[str]):
        """Delete only the reviewed snapshot, rechecking reservations at deletion.

        No age/quota heuristic may remove finished-job inputs or job results.
        A media upload arriving after confirmation is not part of this request.
        """
        if not isinstance(media_ids, list) or not 1 <= len(media_ids) <= 1000 or any(
                not isinstance(value, str) or not valid_id(value) for value in media_ids):
            raise ValueError("Invalid cache cleanup request.")
        removed = skipped = failed = removed_bytes = 0
        with self.storage.media_lock:
            for media_id in dict.fromkeys(media_ids):
                try:
                    removed_bytes += self.remove(media_id)
                    removed += 1
                except (CacheEntryProtected, FileNotFoundError, ValueError):
                    # A job can have reserved this source since the UI snapshot.
                    skipped += 1
                except OSError:
                    failed += 1
        return {"removedCount": removed, "removedBytes": removed_bytes,
                "skippedCount": skipped, "failedCount": failed}
