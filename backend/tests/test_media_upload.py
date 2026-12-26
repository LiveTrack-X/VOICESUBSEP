from __future__ import annotations

import asyncio
import errno
import hashlib
import json
import tempfile
from contextlib import aclosing
from urllib.parse import quote

import pytest
import starlette.formparsers
from fastapi import HTTPException
from fastapi.testclient import TestClient
from starlette.requests import Request

from voicesubsep.app import create_app
from voicesubsep.media_upload import uploaded_media


BOUNDARY = "media-upload-test"
PART = (
    f"--{BOUNDARY}\r\n"
    'Content-Disposition: form-data; name="file"; filename="fixture.wav"\r\n'
    "Content-Type: audio/wav\r\n\r\n"
).encode()
ENDING = f"\r\n--{BOUNDARY}--\r\n".encode()


@pytest.fixture
def spools(monkeypatch, tmp_path):
    opened = []

    def tracked_spool(*args, **kwargs):
        spool = tempfile.SpooledTemporaryFile(*args, dir=tmp_path, **kwargs)
        opened.append(spool)
        return spool

    monkeypatch.setattr(starlette.formparsers, "SpooledTemporaryFile", tracked_spool)
    yield opened
    # Even a failed assertion must not leave test-owned temporary handles open.
    for spool in opened:
        spool.close()


def client_for(tmp_path, probe=None, *, desktop_token=""):
    def fake_probe(path):
        assert path.is_file()
        return {"duration": 1.0, "audioTracks": [{"index": 0, "label": "Audio", "channels": 1}]}

    return TestClient(
        create_app(data_dir=tmp_path / "data", probe=probe or fake_probe, desktop_token=desktop_token),
        base_url="http://127.0.0.1:8787",
    )


def request_from(events):
    iterator = iter(events)

    async def receive():
        event = next(iterator)
        if isinstance(event, BaseException):
            raise event
        return event

    return Request(
        {
            "type": "http", "method": "POST", "path": "/api/media",
            "headers": [(b"content-type", f"multipart/form-data; boundary={BOUNDARY}".encode())],
        },
        receive=receive,
    )


def assert_closed(spools):
    assert spools, "The test must reach multipart temporary-file allocation."
    assert all(spool.closed for spool in spools)


def test_raw_media_writes_and_hashes_without_allocating_a_spool(tmp_path, spools):
    payload = b"streamed-video" * (256 * 1024)
    filename = "긴 영상.mp4"
    with client_for(tmp_path) as client:
        response = client.post("/api/media", content=payload, headers={
            "Content-Type": "application/octet-stream", "X-Media-Name": quote(filename),
            "X-Media-Size": str(len(payload)),
        })
        assert response.status_code == 201, response.text
        result = response.json()
        assert result["name"] == filename
        assert result["bytes"] == len(payload)
        assert result["sha256"] == hashlib.sha256(payload).hexdigest()
        partial = client.get(result["url"], headers={"Range": "bytes=10-200"})
        assert partial.status_code == 206 and partial.content == payload[10:201]
    assert spools == []


def test_desktop_import_requires_token_and_copies_the_verified_selection(tmp_path, spools):
    source = tmp_path / "합성 영상.mp4"
    payload = b"mock media" * (256 * 1024)
    source.write_bytes(payload)
    selected = {"path": str(source), "size": len(payload), "lastModified": source.stat().st_mtime_ns // 1_000_000}
    route = "/api/desktop/media/import"
    token = "test-desktop-secret"
    with client_for(tmp_path, desktop_token=token) as client:
        assert client.post(route, json=selected).status_code == 403
        assert client.post(route, json=selected, headers={"X-VoiceSubSep-Token": "wrong"}).status_code == 403
        headers = {"X-VoiceSubSep-Token": token}
        assert client.post(route, json={**selected, "path": source.name}, headers=headers).status_code == 422
        assert client.post(route, json={**selected, "lastModified": selected["lastModified"] - 10}, headers=headers).status_code == 409
        assert client.get("/api/cache").json()["items"] == []
        result = client.post(route, json=selected, headers=headers)
        assert result.status_code == 201, result.text
        info = result.json()
        assert info["name"] == source.name and info["bytes"] == len(payload)
        assert info["sha256"] == hashlib.sha256(payload).hexdigest()
        assert "copy;dur=" in result.headers["Server-Timing"] and "probe;dur=" in result.headers["Server-Timing"]
        assert str(source.parent) not in result.text
        assert client.get(info["url"], headers={"Range": "bytes=0-31"}).content == payload[:32]
        verify = f"/api/desktop/media/{info['id']}/verify"
        assert client.get(verify).status_code == 403
        checked = client.get(verify, headers=headers)
        assert str(source.parent) not in checked.text
        rows = [json.loads(row) for row in checked.iter_lines()]
        assert rows[-2] == {"progress": len(payload)}
        assert rows[-1] == {"status": "ready", "media": info}
        cached = tmp_path / "data" / "media" / info["id"] / "source.mp4"
        cached.write_bytes(b"x" * len(payload))
        assert json.loads(client.get(verify, headers=headers).text.splitlines()[-1]) == {"status": "corrupt"}
        assert client.post(route, json=selected, headers=headers).json()["id"] != info["id"]
        cached.unlink()
        assert client.get(verify, headers=headers).json() == {"status": "missing"}
    assert spools == [] and source.read_bytes() == payload


@pytest.mark.parametrize("size,expected_hash,status", [
    (5, None, 400), (7, None, 400), (6, "0" * 64, 409), (6, "invalid", 400),
])
def test_raw_media_size_or_identity_mismatch_cannot_commit(tmp_path, spools, size, expected_hash, status):
    def reject_probe(_path):
        pytest.fail("An incomplete or changed file must not reach media inspection.")

    headers = {"Content-Type": "application/octet-stream", "X-Media-Name": "fixture.wav", "X-Media-Size": str(size)}
    if expected_hash:
        headers["X-Media-SHA256"] = expected_hash
    with client_for(tmp_path, reject_probe) as client:
        response = client.post("/api/media", content=iter([b"sam", b"ple"]), headers=headers)
        assert response.status_code == status, response.text
    assert spools == []
    assert list((tmp_path / "data" / "media").iterdir()) == []


def test_raw_media_disconnect_discards_partial_file(tmp_path, spools):
    app = create_app(data_dir=tmp_path / "data", probe=lambda path: pytest.fail(f"Unexpected media probe: {path.name}"))
    endpoint = next(route.endpoint for route in app.routes if getattr(route, "path", "") == "/api/media" and "POST" in route.methods)
    events = iter([
        {"type": "http.request", "body": b"partial", "more_body": True}, {"type": "http.disconnect"},
    ])

    async def receive():
        event = next(events)
        if event["type"] == "http.disconnect":
            assert len(list((tmp_path / "data" / "media").glob("*/source.wav"))) == 1
        return event

    async def simulate():
        request = Request({"type": "http", "headers": [
            (b"content-type", b"application/octet-stream"), (b"x-media-name", b"fixture.wav"), (b"x-media-size", b"14"),
        ]}, receive)
        async with aclosing(uploaded_media(request)) as upload:
            with pytest.raises(HTTPException, match="interrupted") as caught:
                await endpoint(await anext(upload))
            assert caught.value.status_code == 400

    asyncio.run(simulate())
    assert spools == []
    assert list((tmp_path / "data" / "media").iterdir()) == []


def test_actual_route_streams_past_spool_threshold_and_closes_tempfile(tmp_path, spools):
    payload = b"sample" * (256 * 1024)
    with client_for(tmp_path) as client:
        response = client.post("/api/media", files={"file": ("fixture.wav", payload, "audio/wav")})
        assert response.status_code == 201, response.text
        result = response.json()
        assert result["bytes"] == len(payload)
        assert result["sha256"] == hashlib.sha256(payload).hexdigest()
        assert client.get(result["url"]).content == payload
    assert_closed(spools)
    assert spools[0]._rolled  # An actual disk spool, not only a BytesIO fixture.


def test_actual_route_spool_disk_full_is_507_without_leaking_tempfile(tmp_path, spools, monkeypatch):
    tracked = starlette.formparsers.SpooledTemporaryFile

    def failing_spool(*args, **kwargs):
        spool = tracked(*args, **kwargs)
        spool.rollover()

        def full(_data):
            raise OSError(errno.ENOSPC, "synthetic secret temporary path")

        spool.write = full
        return spool

    monkeypatch.setattr(starlette.formparsers, "SpooledTemporaryFile", failing_spool)

    def probe_must_not_run(_path):
        pytest.fail("Incomplete uploads must not reach media inspection.")

    with client_for(tmp_path, probe_must_not_run) as client:
        response = client.post("/api/media", files={"file": ("fixture.wav", b"sample")})
    assert response.status_code == 507
    assert "synthetic secret" not in response.text
    assert_closed(spools)
    assert list((tmp_path / "data" / "media").iterdir()) == []


@pytest.mark.parametrize("filename,status", [("fixture.exe", 415), ("fixture.wav", 422)])
def test_actual_route_rejection_also_closes_spool(tmp_path, spools, filename, status):
    with client_for(tmp_path) as client:
        response = client.post("/api/media", files={"file": (filename, b"")})
    assert response.status_code == status
    assert_closed(spools)


@pytest.mark.parametrize("extra", ["file", "field"])
def test_actual_route_extra_parts_rejected_and_allocated_spool_closed(tmp_path, spools, extra):
    files = [("file", ("fixture.wav", b"sample"))]
    files.append(("file", ("second.wav", b"second")) if extra == "file" else ("metadata", (None, "extra")))
    with client_for(tmp_path) as client:
        response = client.post("/api/media", files=files)
    assert response.status_code == 400
    assert_closed(spools)


def test_actual_route_wrong_field_rejected_and_spool_closed(tmp_path, spools):
    with client_for(tmp_path) as client:
        response = client.post("/api/media", files={"not-file": ("fixture.wav", b"sample")})
    assert response.status_code == 422
    assert_closed(spools)


@pytest.mark.parametrize("ending", [b"", b"\r\n--media-upload-test\r\n"])
def test_actual_route_truncated_multipart_closes_spool(tmp_path, spools, ending):
    with client_for(tmp_path) as client:
        response = client.post(
            "/api/media", content=PART + b"sample" + ending,
            headers={"Content-Type": f"multipart/form-data; boundary={BOUNDARY}"},
        )
    assert response.status_code == 400
    assert_closed(spools)
    assert list((tmp_path / "data" / "media").iterdir()) == []


@pytest.mark.parametrize(
    "headers,body,status",
    [
        ({"Content-Type": "application/json"}, b"{}", 415),
        ({"Content-Type": "multipart/form-data"}, b"bad", 400),
        ({"Content-Type": f"multipart/form-data; boundary={BOUNDARY}"}, b"bad", 400),
    ],
)
def test_invalid_content_type_or_multipart_is_safe_error(tmp_path, headers, body, status):
    with client_for(tmp_path) as client:
        response = client.post("/api/media", content=body, headers=headers)
    assert response.status_code == status


@pytest.mark.parametrize("failure", ["disconnect", "cancel", "disk", "receive-error"])
def test_partial_receive_failure_closes_parser_owned_spool(spools, failure):
    second = {
        "disconnect": {"type": "http.disconnect"},
        "cancel": asyncio.CancelledError(),
        "disk": OSError(errno.ENOSPC, "synthetic secret receive failure"),
        "receive-error": RuntimeError("synthetic receive failure"),
    }[failure]
    request = request_from([{"type": "http.request", "body": PART + b"sample", "more_body": True}, second])

    async def parse():
        generator = uploaded_media(request)
        try:
            if failure == "cancel":
                with pytest.raises(asyncio.CancelledError):
                    await anext(generator)
            elif failure == "receive-error":
                with pytest.raises(RuntimeError, match="synthetic receive failure"):
                    await anext(generator)
            else:
                with pytest.raises(HTTPException) as error:
                    await anext(generator)
                assert error.value.status_code == (507 if failure == "disk" else 400)
                assert "synthetic secret" not in error.value.detail
        finally:
            await generator.aclose()

    asyncio.run(parse())
    assert_closed(spools)


def test_endpoint_cancellation_closes_yielded_spool(spools):
    request = request_from([{"type": "http.request", "body": PART + b"sample" + ENDING, "more_body": False}])

    async def run_endpoint():
        generator = uploaded_media(request)
        file = await anext(generator)
        assert await file.read() == b"sample"
        assert not file.file.closed
        with pytest.raises(asyncio.CancelledError):
            await generator.athrow(asyncio.CancelledError())
        assert file.file.closed

    asyncio.run(run_endpoint())
    assert_closed(spools)


def test_generator_close_closes_yielded_spool_without_async_file_close(spools, monkeypatch):
    request = request_from([{"type": "http.request", "body": PART + b"sample" + ENDING, "more_body": False}])

    async def run_endpoint():
        generator = uploaded_media(request)
        file = await anext(generator)

        async def cancelled_close():
            raise asyncio.CancelledError()

        monkeypatch.setattr(file, "close", cancelled_close)
        await generator.aclose()
        assert file.file.closed

    asyncio.run(run_endpoint())
    assert_closed(spools)
