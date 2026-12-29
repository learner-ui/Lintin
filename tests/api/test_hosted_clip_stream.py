"""Hosted Clip integration with real local decoders and a simulated HTTP publisher."""

import re
import shutil
import subprocess

import httpx
import pytest
import respx

from .test_hosted_audio import _audio_artifact
from .test_user_isolation import _upload_as, hosted_users

pytestmark = pytest.mark.usefixtures("public_feed_dns")
requires_media = pytest.mark.skipif(
    not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="ffmpeg"
)
SOURCE = "https://example.com/audio.mp3"
CDN = "https://cdn.example.com/content?signature=temporary"
CLIP = {"episode_id": 1, "start_seconds": 0.5, "end_seconds": 1.5, "title": "引用片段"}


def _fixture(path, seconds):
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            f"sine=frequency=440:duration={seconds}",
            "-b:a",
            "128k",
            str(path),
        ],
        check=True,
    )
    return path.read_bytes()


@requires_media
@pytest.mark.parametrize(("extension", "seconds", "start"), [("mp3", 3, 0.5), ("m4a", 40, 31)])
@respx.mock
def test_remote_clip_seeks_decodes_and_never_saves_audio(tmp_path, extension, seconds, start):
    alice, bob, database = hosted_users(tmp_path)
    _audio_artifact(database.path, 1, tmp_path / "gone", "purged")
    payload = _fixture(tmp_path / f"input.{extension}", seconds)
    if extension == "m4a":
        assert payload.find(b"moov") > payload.find(b"mdat") > 0
    offsets = []

    def serve(request):
        match = re.fullmatch(r"bytes=([0-9]+)-", request.headers["range"])
        assert match and request.headers["accept-encoding"] == "identity"
        assert "cookie" not in request.headers and "authorization" not in request.headers
        offset = int(match[1])
        offsets.append(offset)
        total = len(payload)
        if offset >= total:
            return httpx.Response(416, headers={"Content-Range": f"bytes */{total}"})
        return httpx.Response(
            206,
            content=payload[offset:],
            headers={
                "Content-Range": f"bytes {offset}-{total - 1}/{total}",
                "Accept-Ranges": "bytes",
            },
        )

    redirect = respx.get(SOURCE).respond(302, headers={"Location": CDN})
    respx.get(CDN).mock(side_effect=serve)
    invalid = alice.post(
        "/api/clips", json={**CLIP, "start_seconds": seconds, "end_seconds": seconds + 1}
    )
    assert invalid.status_code == 400 and alice.get("/api/clips").json() == []
    created = alice.post(
        "/api/clips", json={**CLIP, "start_seconds": start, "end_seconds": start + 1}
    )
    assert created.status_code == 200, created.text
    assert created.json()["path"] == ""
    path = f"/api/clips/{created.json()['id']}/audio"
    offsets.clear()
    before = redirect.call_count
    assert bob.get(path).status_code == 404
    assert not offsets and redirect.call_count == before
    audio = alice.get(path)
    assert audio.status_code == 200 and audio.headers["content-type"] == "audio/aac"
    assert audio.headers["cache-control"] == "no-store"
    assert redirect.call_count == before + 1 and offsets[0] == 0
    if extension == "mp3":
        assert offsets == [0]  # No second URL resolution or one-byte preflight.
    else:
        assert any(offset > 0 for offset in offsets)  # Real tail index and seek.
    decoded = subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "aac",
            "-i",
            "pipe:0",
            "-f",
            "s16le",
            "-ar",
            "8000",
            "-ac",
            "1",
            "pipe:1",
        ],
        input=audio.content,
        capture_output=True,
        check=True,
    )
    assert 0.95 <= len(decoded.stdout) / (8000 * 2) <= 1.15
    assert not any((tmp_path / "data" / "clips").glob("*"))
    assert not any((tmp_path / "data" / "audio").glob("*"))


@respx.mock
def test_remote_failures_return_errors_before_headers_and_create_no_clips(tmp_path):
    alice, _, database = hosted_users(tmp_path)
    _audio_artifact(database.path, 1, tmp_path / "gone", "purged")
    with database.connect() as connection:
        connection.execute(
            """INSERT INTO clips(id,user_id,episode_id,start_seconds,end_seconds,title,
               path,status,created_at) VALUES ('saved',2,1,0.5,1.5,'clip','','SUCCEEDED','now')"""
        )
    route = respx.get(SOURCE)
    for failure, expected in (
        (httpx.Response(404), 404),
        (httpx.Response(410), 404),
        (httpx.Response(503), 503),
        (httpx.Response(416), 503),
        (httpx.ReadTimeout("sensitive CDN address"), 503),
        (httpx.Response(302, headers={"location": "http://localhost/audio"}), 404),
    ):
        route.mock(side_effect=[failure, failure])
        before = route.call_count
        created = alice.post("/api/clips", json=CLIP)
        audio = alice.get("/api/clips/saved/audio")
        assert created.status_code == audio.status_code == expected
        assert audio.headers["content-type"] == "application/json"
        assert "sensitive" not in created.text + audio.text
        assert route.call_count == before + 2
    assert [clip["id"] for clip in alice.get("/api/clips").json()] == ["saved"]


@requires_media
@respx.mock
def test_bad_audio_emits_no_success_response_and_cannot_create_a_clip(tmp_path):
    alice, _, database = hosted_users(tmp_path)
    source = tmp_path / "data" / "audio" / "valid.m4a"
    source.parent.mkdir(parents=True, exist_ok=True)
    _fixture(source, 3)
    _audio_artifact(database.path, 1, source, "succeeded")
    saved = alice.post("/api/clips", json=CLIP).json()["id"]
    _audio_artifact(database.path, 1, source, "purged")
    respx.get(SOURCE).respond(200, content=b"not an audio file")
    assert alice.post("/api/clips", json=CLIP).status_code == 400
    response = alice.get(f"/api/clips/{saved}/audio")
    assert response.status_code == 422 and response.json()["detail"]
    assert [clip["id"] for clip in alice.get("/api/clips").json()] == [saved]


@requires_media
def test_hosted_clip_checks_visibility_and_managed_root_before_opening_files(tmp_path):
    alice, bob, database = hosted_users(tmp_path)
    private_id = _upload_as(database, 2, "a" * 64, "私人上传")
    request = {**CLIP, "episode_id": private_id}
    root = tmp_path / "data" / "uploads"
    root.mkdir(parents=True, exist_ok=True)
    fixture = tmp_path / "outside.m4a"
    payload = _fixture(fixture, 3)
    link = root / "link.m4a"
    link.symlink_to(fixture)
    _audio_artifact(database.path, private_id, link, "succeeded")
    assert alice.post("/api/clips", json=request).status_code == 404
    stored = root / "allowed.m4a"
    stored.write_bytes(payload)
    _audio_artifact(database.path, private_id, stored, "succeeded")
    assert bob.post("/api/clips", json=request).status_code == 404
    assert bob.get("/api/clips").json() == []
    assert alice.post("/api/clips", json=request).status_code == 200
