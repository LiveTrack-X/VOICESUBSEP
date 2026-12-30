"""A fast review must still check the same bytes that entered the project."""
import hashlib
import os
from pathlib import Path
import time

import pytest

from voicesubsep import media_identity
from voicesubsep.rendering import RenderCancelled

windows = pytest.mark.skipif(os.name != "nt", reason="Windows sharing mode")


@pytest.fixture
def review(tmp_path, monkeypatch):
    monkeypatch.setattr(media_identity, "REVIEW_MIN_BYTES", 1)
    path = tmp_path / "media" / ("b" * 32) / "source.wav"
    path.parent.mkdir(parents=True)
    data = b"0123456789"
    path.write_bytes(data)
    identity = {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
    source = media_identity.ReviewSource(tmp_path / "media")
    try:
        yield source, path, identity
    finally:
        source.close()


@windows
def test_review_pins_only_one_immutable_verified_copy(review, monkeypatch):
    source, path, identity = review
    calls = []
    verify = media_identity.verify_snapshot_source

    def count(*args, **kwargs):
        calls.append(1)
        return verify(*args, **kwargs)

    monkeypatch.setattr(media_identity, "verify_snapshot_source", count)
    for _ in range(3):
        source.verify(identity, identity, path, lambda: False)
        assert source.held
    assert len(calls) == 1
    assert path.read_bytes() == b"0123456789"
    with pytest.raises(PermissionError):
        path.open("r+b").close()
    with pytest.raises(RenderCancelled):
        source.verify(identity, identity, path, lambda: True)
    with pytest.raises(ValueError, match="does not match"):
        source.verify(identity, dict(identity, sha256="0" * 64), path, lambda: False)
    source.close()
    assert not source.held
    path.open("r+b").close()


@windows
def test_same_size_replacement_restoring_mtime_is_caught_and_cache_deletion_works(review):
    source, path, identity = review
    source.verify(identity, identity, path, lambda: False)
    assert source.held
    mtime = path.stat().st_mtime_ns
    replacement = path.with_name("other.wav")
    replacement.write_bytes(b"9876543210")
    os.utime(replacement, ns=(mtime, mtime))
    path.replace(path.with_name("old.wav"))
    replacement.replace(path)
    with pytest.raises(ValueError, match="does not match"):
        source.verify(identity, identity, path, lambda: False)
    assert not source.held
    path.write_bytes(b"0123456789")
    source.verify(identity, identity, path, lambda: False)
    path.unlink()  # explicit cache cleanup remains available
    source.close()
    assert not path.exists()


def test_no_reuse_for_external_paths_hardlinks_writers_or_small_files(review, monkeypatch):
    source, path, identity = review
    external = path.parents[2] / "original.wav"
    external.write_bytes(path.read_bytes())
    source.verify(identity, identity, external, lambda: False)
    assert not source.held
    with path.open("r+b"):
        source.verify(identity, identity, path, lambda: False)
        assert not source.held
    alias = path.with_name("another.wav")
    alias.hardlink_to(path)
    source.verify(identity, identity, path, lambda: False)
    assert not source.held
    alias.unlink()
    monkeypatch.setattr(media_identity, "REVIEW_MIN_BYTES", 10_000)
    source.verify(identity, identity, path, lambda: False)
    assert not source.held
    path.write_bytes(b"9876543210")
    with pytest.raises(ValueError, match="does not match"):
        source.verify(identity, identity, path, lambda: False)


@windows
def test_cancelled_initial_hash_releases_handle(review):
    source, path, identity = review
    remaining = iter((False, False, False, True))
    with pytest.raises(RenderCancelled):
        source.verify(identity, identity, path, lambda: next(remaining, True))
    assert not source.held
    path.open("r+b").close()


@windows
def test_queue_releases_handle_during_idle_and_shutdown(review, monkeypatch):
    from voicesubsep import speech_tools
    from voicesubsep.storage import Storage
    _, path, identity = review
    storage = Storage(path.parents[2])
    storage.initialize()
    monkeypatch.setattr(storage, "get_media", lambda _: (identity, path))
    monkeypatch.setattr(speech_tools, "REVIEW_IDLE_SECONDS", .2)
    observed = []

    def runner(path, **opts):
        observed.append(manager._review_source.held)
        return {}

    manager = speech_tools.SpeechToolsManager(storage, runner=runner)
    manager.start()

    def run(kind):
        job = manager.submit(dict(mediaId=path.parent.name, sourceIdentity=identity, kind=kind, audioTrack=0,
            whisperModel="small", language="ko", vocabulary=[], targets=[], references=[], localAsrEngine="whisper",
            cohereModel="unused"))
        deadline = time.monotonic() + 4
        while manager.get(job)["status"] not in speech_tools.TERMINAL and time.monotonic() < deadline:
            time.sleep(.01)
        assert manager.get(job)["status"] == "completed"

    try:
        run("voice-preview")
        deadline = time.monotonic() + 4
        while manager._review_source.held and time.monotonic() < deadline:
            time.sleep(.01)
        assert not manager._review_source.held
        run("overlap-recovery")
        run("word-retranscribe")
        run("voice-match")
        assert observed == [True, True, False, True]
    finally:
        manager.stop()
    path.open("r+b").close()
