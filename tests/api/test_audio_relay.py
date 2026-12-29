import httpx
import pytest

from podcast_news_lab.episodes.audio_relay import AudioRelayError, open_audio_relay

from .test_hosted_audio import _audio_artifact
from .test_user_isolation import hosted_users


def _public_only(url: str) -> None:
    if "internal" in url:
        raise ValueError("RSS preview requires a public network address")


def test_relay_streams_publisher_audio_after_validating_every_redirect():
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        if request.url.path == "/feed/episode.m4a":
            return httpx.Response(302, headers={"location": "https://cdn.example/a.m4a"})
        return httpx.Response(200, content=b"audio-bytes", headers={"content-type": "audio/mp4"})

    chunks, headers, status = open_audio_relay(
        "https://podcast.example/feed/episode.m4a",
        validate=_public_only,
        transport=httpx.MockTransport(handler),
    )
    assert b"".join(chunks) == b"audio-bytes"
    assert status == 200
    assert headers["Content-Type"] == "audio/mp4" and headers["Cache-Control"] == "no-store"
    assert headers["X-Accel-Buffering"] == "no"
    assert seen == ["https://podcast.example/feed/episode.m4a", "https://cdn.example/a.m4a"]


def test_relay_refuses_redirects_into_private_networks_and_oversized_audio():
    def to_internal(request: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"location": "http://internal.local/secret"})

    with pytest.raises(AudioRelayError):
        open_audio_relay(
            "https://podcast.example/a.m4a",
            validate=_public_only,
            transport=httpx.MockTransport(to_internal),
        )

    def huge(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"content-length": str(2 * 1024**3)})

    with pytest.raises(AudioRelayError):
        open_audio_relay(
            "https://podcast.example/a.m4a",
            validate=_public_only,
            transport=httpx.MockTransport(huge),
        )


def test_relay_route_rejects_a_loopback_enclosure(tmp_path):
    alice, _bob, database = hosted_users(tmp_path)
    with database.connect() as connection:
        connection.execute(
            "UPDATE episodes SET enclosure_url='http://127.0.0.1:8877/api/health' WHERE id=1"
        )
    _audio_artifact(database.path, 1, tmp_path / "gone.m4a", "purged")
    assert alice.get("/api/episodes/1/audio", follow_redirects=False).status_code == 307
    relayed = alice.get("/api/episodes/1/audio?relay=1")
    assert relayed.status_code == 502


@pytest.mark.parametrize(
    "status,range_value,body", [(206, "bytes 20-23/100", b"abcd"), (416, "bytes */100", b"")]
)
def test_playback_range_and_status_survive_redirects(status, range_value, body):
    def handler(request):
        assert request.headers["range"] == "bytes=20-23"
        assert request.headers["if-range"] == '"v1"'
        assert request.headers["accept-encoding"] == "identity"
        if request.url.host == "podcast.example":
            return httpx.Response(307, headers={"location": "https://cdn.example/audio"})
        return httpx.Response(
            status,
            content=body,
            headers={
                "Content-Range": range_value,
                "Content-Type": "audio/mp4",
                "Accept-Ranges": "bytes",
            },
        )

    chunks, headers, result = open_audio_relay(
        "https://podcast.example/audio",
        validate=_public_only,
        transport=httpx.MockTransport(handler),
        byte_range="bytes=20-23",
        if_range='"v1"',
    )
    assert result == status and headers["Content-Range"] == range_value
    assert b"".join(chunks) == body


def test_playback_refuses_malformed_ranges_before_fetching():
    with pytest.raises(AudioRelayError, match="单段"):
        open_audio_relay("https://cdn.example/audio", byte_range="bytes=0-1,4-5")


@pytest.mark.parametrize(
    ("byte_range", "content_range", "length"),
    [
        ("bytes=20-23", "bytes 10-13/100", "4"),
        ("bytes=20-23", "bytes 20-24/100", "5"),
        ("bytes=20-23", "bytes 20-23/100", "3"),
        ("bytes=20-23", "bytes 20-23/23", "4"),
        ("bytes=-4", "bytes 20-23/100", "4"),
        ("bytes=20-23", "bytes 20-23/100", "4,4"),
        ("bytes=20-", "bytes 20-23/1073741825", "4"),
    ],
)
def test_relay_rejects_inconsistent_or_oversized_range_responses(byte_range, content_range, length):
    upstream = httpx.Response(
        206,
        headers={"Content-Range": content_range, "Content-Length": length},
        content=b"abcd",
    )
    with pytest.raises(AudioRelayError):
        open_audio_relay(
            "https://cdn.example/audio", validate=_public_only,
            transport=httpx.MockTransport(lambda _: upstream), byte_range=byte_range,
        )
    assert upstream.is_closed


def test_relay_masks_upstream_timeouts_and_preserves_head_responses():
    def source(request):
        if request.method == "HEAD":
            return httpx.Response(200, headers={"content-length": "1024"})
        raise httpx.ReadTimeout("private query")

    transport = httpx.MockTransport(source)
    url = "https://cdn.example/audio"
    with pytest.raises(AudioRelayError) as failure:
        open_audio_relay(url, validate=_public_only, transport=transport)
    assert "private query" not in str(failure.value)
    chunks, headers, status = open_audio_relay(
        url, validate=_public_only, transport=transport, method="HEAD"
    )
    assert status == 200 and headers["Content-Length"] == "1024" and not list(chunks)
