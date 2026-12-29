from __future__ import annotations

import logging
import socket
import ssl
import subprocess
import threading
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from unittest.mock import Mock
from urllib.parse import urlsplit

import httpcore
import httpx
import pytest
import respx
from tenacity import wait_none

from podcast_news_lab.config import DownloadConfig
from podcast_news_lab.db import Database
from podcast_news_lab.download.manager import DownloadManager, PermanentDownloadError
from podcast_news_lab.feeds.external import ExternalSourceError, fetch_xiaoyuzhou
from podcast_news_lab.feeds.rss import RSSParseError, fetch_rss_conditionally, parse_rss_bytes
from podcast_news_lab.jobs import JobManager
from podcast_news_lab.library.catalog_feed_healer import _fetch_public_rss_safely
from podcast_news_lab.library.clip_stream import ClipSourceUnavailable, StreamedClipMedia
from podcast_news_lab.library.feed_preview_service import fetch_preview_bytes
from podcast_news_lab.network import (
    OutboundURLRejected,
    ValidatedOutboundURL,
    _PinnedNetworkBackend,
    open_validated_stream,
    validate_outbound_url,
)
from tests.api.support import seeded_client

PUBLIC_RSS = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Public Show</title>
    <item>
      <title>Episode 1</title>
      <guid>ep-1</guid>
      <pubDate>Wed, 03 Jun 2026 08:00:00 GMT</pubDate>
      <enclosure url="https://cdn.example.org/ep1.mp3" length="1234" type="audio/mpeg"/>
    </item>
  </channel>
</rss>"""


class _StubServer:
    def __init__(self) -> None:
        self.requests: list[str] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                outer.requests.append(self.path)
                self.send_response(200)
                self.send_header("Content-Type", "text/plain")
                self.end_headers()
                self.wfile.write(b"internal-secret")

            def log_message(self, format: str, *args: object) -> None:  # noqa: A002
                return

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self._server.server_address[1]
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)


@pytest.fixture
def loopback_stub() -> _StubServer:
    stub = _StubServer()
    try:
        yield stub
    finally:
        stub.close()


def _fake_public_dns(host_ips: dict[str, list[str]]):
    def fake_getaddrinfo(
        host: str, port: int, *args: Any, **kwargs: Any
    ) -> list[tuple[int, int, int, str, tuple[str, int]]]:
        ips = host_ips.get(host.lower())
        if ips is None:
            raise socket.gaierror(-2, "Name or service not known")
        result = []
        for ip in ips:
            family = socket.AF_INET6 if ":" in ip else socket.AF_INET
            sockaddr: Any = (ip, port, 0, 0) if family == socket.AF_INET6 else (ip, port)
            result.append((family, socket.SOCK_STREAM, 6, "", sockaddr))
        return result

    return fake_getaddrinfo


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1/feed.xml",
        "http://127.0.0.1:80/feed.xml",
        "http://[::1]/feed.xml",
        "http://localhost/feed.xml",
        "http://sub.localhost/feed.xml",
        "http://10.0.0.1/feed.xml",
        "http://172.16.0.1/feed.xml",
        "http://192.168.1.10/feed.xml",
        "http://169.254.169.254/latest/meta-data/",
        "http://[fe80::1]/feed.xml",
        "http://[::ffff:127.0.0.1]/feed.xml",
        "http://[::ffff:10.0.0.1]/feed.xml",
        "http://[::ffff:169.254.169.254]/feed.xml",
        "http://[::ffff:0:7f00:1]/feed.xml",
        "https://user:pass@example.org/feed.xml",
        "https://[example.org/feed",
        "https://bad host.example/rss",
        "https://@example.org/feed",
        "https://bad\thost.example/rss",
        "http://example.org:8080/feed.xml",
        "file:///etc/passwd",
        "ftp://example.org/feed.xml",
    ],
)
def test_validate_outbound_url_rejects_non_public_and_malformed_urls(url: str) -> None:
    with pytest.raises(OutboundURLRejected):
        validate_outbound_url(url)


@pytest.mark.parametrize("code,attempts", [(socket.EAI_AGAIN, 4), (socket.EAI_NONAME, 1)])
def test_rss_retries_only_temporary_dns_errors(monkeypatch, code, attempts):
    lookup = Mock(side_effect=socket.gaierror(code, "DNS failure"))
    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    fetch = fetch_rss_conditionally.retry_with(wait=wait_none())
    with pytest.raises(socket.gaierror):
        fetch("https://feeds.example.org/rss", 1)
    assert lookup.call_count == attempts


@respx.mock
def test_rss_recovers_from_a_temporary_dns_error(monkeypatch):
    lookup = Mock(side_effect=[
        socket.gaierror(socket.EAI_AGAIN, "temporary failure"),
        [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))],
    ])
    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    url = "https://feeds.example.org/rss"
    route = respx.get(url).respond(200, content=PUBLIC_RSS)
    result = fetch_rss_conditionally.retry_with(wait=wait_none())(url, 1)
    assert result.feed is not None and result.feed.podcast.title == "Public Show"
    assert lookup.call_count == 2
    assert route.call_count == 1


def test_transport_pins_both_hops_and_preserves_https_identity(monkeypatch):
    """Exercise HTTPX and httpcore together, substituting only the TCP stream."""
    hosts = {"feeds.example.org": "93.184.216.34", "cdn.example.org": "93.184.216.35"}
    lookup = Mock(wraps=_fake_public_dns({host: [ip] for host, ip in hosts.items()}))
    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    monkeypatch.setenv("HTTPS_PROXY", "http://unexpected.example.org:8080")
    connected = []
    tls_names = []
    requests = bytearray()
    replies = iter([
        b"HTTP/1.1 302 Found\r\nLocation: https://cdn.example.org/audio\r\n"
        b"Content-Length: 0\r\n\r\n",
        b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nabc",
    ])

    class Stream(httpcore.MockStream):
        def get_extra_info(self, info):
            if info == "server_addr":
                return connected[-1], 443
            return super().get_extra_info(info)

        def start_tls(self, ssl_context, server_hostname=None, timeout=None):
            assert ssl_context.check_hostname and ssl_context.verify_mode == ssl.CERT_REQUIRED
            tls_names.append(server_hostname)
            return self

        def write(self, buffer, timeout=None):
            requests.extend(buffer)

    def connect(self, host, port, **kwargs):
        assert port == 443
        connected.append(host)
        return Stream([next(replies)])

    monkeypatch.setattr(httpcore.SyncBackend, "connect_tcp", connect)
    with open_validated_stream("https://feeds.example.org/audio") as (response, final_url):
        assert final_url == "https://cdn.example.org/audio"
        assert response.read() == b"abc"
    assert [call.args[0] for call in lookup.call_args_list] == list(hosts)
    assert connected == list(hosts.values()) and tls_names == list(hosts)
    assert all(f"Host: {host}\r\n".encode() in requests for host in hosts)


@pytest.mark.parametrize("operation", ["preview", "heal", "xiaoyuzhou"])
def test_feed_reads_reuse_validated_dns_at_the_actual_connection(monkeypatch, operation):
    lookup = Mock(wraps=_fake_public_dns({"feeds.example.org": ["93.184.216.34"]}))
    connect = Mock(side_effect=RuntimeError("stop before socket"))
    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    monkeypatch.setattr(httpcore.SyncBackend, "connect_tcp", connect)
    with pytest.raises(RuntimeError, match="stop before socket"):
        url = "https://feeds.example.org/rss"
        if operation == "preview":
            fetch_preview_bytes(url)
        elif operation == "heal":
            _fetch_public_rss_safely(url, requested_count=1, apple=None, timeout_seconds=2)
        else:
            fetch_xiaoyuzhou(url, 1)
    assert lookup.call_count == 1
    assert connect.call_args.args[:2] == ("93.184.216.34", 443)


@respx.mock
def test_xiaoyuzhou_redirects_are_validated_before_the_next_request(monkeypatch):
    monkeypatch.setattr(
        socket, "getaddrinfo", _fake_public_dns({"www.xiaoyuzhoufm.com": ["93.184.216.34"]})
    )
    url = "https://www.xiaoyuzhoufm.com/podcast/example?token=sensitive"
    respx.get(url).respond(302, headers={"location": "http://localhost/other"})
    with pytest.raises(ExternalSourceError) as error:
        fetch_xiaoyuzhou(url, 1)
    assert "sensitive" not in str(error.value)
    assert isinstance(error.value.__cause__, OutboundURLRejected)
    assert len(respx.calls) == 1


@pytest.mark.parametrize(
    "resolved_ips",
    [
        ["127.0.0.1"],
        ["::1"],
        ["10.0.0.5"],
        ["172.16.12.3"],
        ["192.168.0.1"],
        ["169.254.169.254"],
        ["::ffff:127.0.0.1"],
        ["::ffff:10.0.0.1"],
        ["93.184.216.34", "127.0.0.1"],
    ],
)
def test_validate_outbound_url_rejects_dns_resolving_to_non_global_ip(
    monkeypatch: pytest.MonkeyPatch,
    resolved_ips: list[str],
) -> None:
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        _fake_public_dns({"rebind.example.org": resolved_ips}),
    )
    with pytest.raises(OutboundURLRejected):
        validate_outbound_url("https://rebind.example.org/feed.xml")


def test_validate_outbound_url_accepts_global_ips(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        _fake_public_dns(
            {"feeds.example.org": ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"]}
        ),
    )
    validated = validate_outbound_url("https://feeds.example.org/rss.xml")
    assert validated.hostname == "feeds.example.org"
    assert validated.port == 443
    assert validated.addresses == ("93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946")


def test_pinned_network_backend_connects_to_pinned_ip_and_verifies_peer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    connected_hosts: list[str] = []

    class FakeStream:
        def __init__(self, peer_ip: str) -> None:
            self.peer_ip = peer_ip
            self.closed = False

        def get_extra_info(self, info: str) -> Any:
            if info == "server_addr":
                return (self.peer_ip, 443)
            return None

        def close(self) -> None:
            self.closed = True

    def fake_super_connect(self, host: str, port: int, **kwargs: Any) -> FakeStream:
        del self, port, kwargs
        connected_hosts.append(host)
        return FakeStream(host)

    monkeypatch.setattr(httpcore.SyncBackend, "connect_tcp", fake_super_connect)
    # Even if DNS rebinds to 127.0.0.1 later, pinned IP is used.
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        _fake_public_dns({"rebind.example.org": ["127.0.0.1"]}),
    )
    pinned = {
        ("rebind.example.org", 443): ValidatedOutboundURL(
            url="https://rebind.example.org/feed.xml",
            scheme="https",
            hostname="rebind.example.org",
            port=443,
            addresses=("93.184.216.34",),
        )
    }
    backend = _PinnedNetworkBackend(pinned)
    stream = backend.connect_tcp("rebind.example.org", 443)
    assert connected_hosts == ["93.184.216.34"]
    assert not stream.closed
    with pytest.raises(OutboundURLRejected, match="Missing validated"):
        backend.connect_tcp("other.example.org", 443)
    assert connected_hosts == ["93.184.216.34"]

    # If the underlying socket somehow reports a non-global peer address, close and reject it.
    for other_ip in ("127.0.0.1", "93.184.216.35"):
        bad_stream = FakeStream(other_ip)
        monkeypatch.setattr(httpcore.SyncBackend, "connect_tcp", Mock(return_value=bad_stream))
        with pytest.raises(OutboundURLRejected):
            backend.connect_tcp("rebind.example.org", 443)
        assert bad_stream.closed


@pytest.mark.parametrize(
    "bad_url_template",
    [
        "http://127.0.0.1:{port}/secret?token=supersecret",
        "http://127.0.0.1/feed.xml?token=supersecret",
        "http://[::1]/feed.xml?token=supersecret",
        "http://10.0.0.1/feed.xml?token=supersecret",
        "http://172.16.0.1/feed.xml?token=supersecret",
        "http://192.168.1.1/feed.xml?token=supersecret",
        "http://169.254.169.254/latest/meta-data/?token=supersecret",
        "http://[::ffff:127.0.0.1]/feed.xml?token=supersecret",
        "https://[example.org/feed?token=supersecret",
        "https://bad host.example/feed?token=supersecret",
    ],
)
def test_import_podcast_api_rejects_non_public_urls_with_http_400(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    loopback_stub: _StubServer,
    bad_url_template: str,
) -> None:
    launched: list[dict[str, Any]] = []
    monkeypatch.setattr(JobManager, "launch", lambda self, **kwargs: launched.append(kwargs) or "j")
    client = seeded_client(tmp_path)

    bad_url = bad_url_template.format(port=loopback_stub.port)
    response = client.post("/api/podcasts/import", json={"url": bad_url, "limit": 5})

    assert response.status_code == 400
    detail = response.json()["detail"]
    assert "supersecret" not in detail
    assert "127.0.0.1" not in detail
    assert "169.254.169.254" not in detail
    assert launched == []
    assert loopback_stub.requests == []


def test_parse_rss_bytes_rejects_non_public_enclosure_urls() -> None:
    rss = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Malicious Show</title>
    <item>
      <title>Loopback</title>
      <pubDate>Wed, 03 Jun 2026 08:00:00 GMT</pubDate>
      <enclosure url="http://127.0.0.1/secret.mp3" type="audio/mpeg"/>
    </item>
    <item>
      <title>Metadata</title>
      <pubDate>Wed, 03 Jun 2026 08:01:00 GMT</pubDate>
      <enclosure url="http://169.254.169.254/latest/meta-data/" type="audio/mpeg"/>
    </item>
    <item>
      <title>MappedV6</title>
      <pubDate>Wed, 03 Jun 2026 08:02:00 GMT</pubDate>
      <enclosure url="http://[::ffff:127.0.0.1]/secret.mp3" type="audio/mpeg"/>
    </item>
  </channel>
</rss>"""
    with pytest.raises(RSSParseError):
        parse_rss_bytes(rss, "https://feeds.example.org/rss.xml", requested_count=5)


@respx.mock
def test_fetch_rss_conditionally_blocks_direct_and_multi_hop_redirects_to_loopback(
    monkeypatch: pytest.MonkeyPatch,
    loopback_stub: _StubServer,
) -> None:
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        _fake_public_dns(
            {
                "hop1.example.org": ["93.184.216.34"],
                "hop2.example.org": ["93.184.216.35"],
                "final.example.org": ["93.184.216.36"],
            }
        ),
    )

    # Direct loopback URL is rejected before connecting.
    with pytest.raises(OutboundURLRejected):
        fetch_rss_conditionally(
            f"http://127.0.0.1:{loopback_stub.port}/feed.xml", requested_count=2
        )
    assert loopback_stub.requests == []

    # Multi-hop 302 redirect ending at loopback is rejected before hitting loopback.
    respx.get("https://hop1.example.org/feed.xml").mock(
        return_value=httpx.Response(302, headers={"Location": "https://hop2.example.org/step2"})
    )
    respx.get("https://hop2.example.org/step2").mock(
        return_value=httpx.Response(
            302, headers={"Location": f"http://127.0.0.1:{loopback_stub.port}/secret"}
        )
    )
    with pytest.raises(OutboundURLRejected):
        fetch_rss_conditionally("https://hop1.example.org/feed.xml", requested_count=2)
    assert loopback_stub.requests == []

    # Safe public multi-hop redirect succeeds.
    respx.get("https://hop1.example.org/public.xml").mock(
        return_value=httpx.Response(302, headers={"Location": "https://final.example.org/rss.xml"})
    )
    respx.get("https://final.example.org/rss.xml").mock(
        return_value=httpx.Response(200, content=PUBLIC_RSS)
    )
    result = fetch_rss_conditionally("https://hop1.example.org/public.xml", requested_count=2)
    assert result.final_url == "https://final.example.org/rss.xml"
    assert result.feed is not None
    assert result.feed.podcast.title == "Public Show"


@respx.mock
def test_download_manager_blocks_direct_and_redirect_to_loopback(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    loopback_stub: _StubServer,
) -> None:
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        _fake_public_dns(
            {
                "cdn1.example.org": ["93.184.216.34"],
                "cdn2.example.org": ["93.184.216.35"],
            }
        ),
    )
    database = Database(tmp_path / "data" / "db.sqlite3")
    database.migrate()
    manager = DownloadManager(
        database,
        tmp_path / "data",
        DownloadConfig(minimum_free_gib=0),
        logging.getLogger("test-ssrf-download"),
    )
    part_path = manager.audio_dir / "episode.mp3.part"

    # Direct loopback target is rejected immediately.
    with pytest.raises(PermanentDownloadError) as direct_exc:
        manager._stream_download(
            f"http://127.0.0.1:{loopback_stub.port}/audio.mp3?token=secret",
            part_path,
        )
    assert "secret" not in str(direct_exc.value)
    assert "127.0.0.1" not in str(direct_exc.value)
    assert loopback_stub.requests == []

    # Multi-hop redirect to loopback is rejected immediately.
    respx.get("https://cdn1.example.org/audio.mp3").mock(
        return_value=httpx.Response(302, headers={"Location": "https://cdn2.example.org/hop.mp3"})
    )
    respx.get("https://cdn2.example.org/hop.mp3").mock(
        return_value=httpx.Response(
            302, headers={"Location": f"http://127.0.0.1:{loopback_stub.port}/secret.mp3"}
        )
    )
    with pytest.raises(PermanentDownloadError):
        manager._stream_download("https://cdn1.example.org/audio.mp3", part_path)
    assert loopback_stub.requests == []

    # Safe public redirect downloads cleanly.
    respx.get("https://cdn1.example.org/public.mp3").mock(
        return_value=httpx.Response(302, headers={"Location": "https://cdn2.example.org/final.mp3"})
    )
    respx.get("https://cdn2.example.org/final.mp3").mock(
        return_value=httpx.Response(200, content=b"public-audio-bytes")
    )
    manager._stream_download("https://cdn1.example.org/public.mp3", part_path)
    assert part_path.read_bytes() == b"public-audio-bytes"

    # Error messages are persisted in artifacts and can be displayed to users.
    for status, error_type in [(403, PermanentDownloadError), (501, httpx.HTTPStatusError)]:
        url = f"https://cdn1.example.org/{status}.mp3?token=sensitive"
        respx.get(url).respond(status)
        with pytest.raises(error_type, match=str(status)) as error:
            manager._stream_download(url, part_path)
        assert "sensitive" not in str(error.value)
        assert "example.org" not in str(error.value)
        assert part_path.read_bytes() == b"public-audio-bytes"


@respx.mock
def test_streamed_clip_media_blocks_non_public_urls_and_restricts_protocols(
    monkeypatch: pytest.MonkeyPatch,
    loopback_stub: _StubServer,
) -> None:
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        _fake_public_dns(
            {
                "media.example.org": ["93.184.216.34"],
                "cdn.example.org": ["93.184.216.35"],
                "127.0.0.1": ["127.0.0.1"],
            }
        ),
    )
    ran_commands: list[list[str]] = []

    def read_input(command, kwargs):
        assert not any(k.lower().endswith("_proxy") for k in kwargs["env"])
        source = command[command.index("-i") + 1] if "-i" in command else command[-1]
        parsed = urlsplit(source)
        assert parsed.hostname == "127.0.0.1" and parsed.port
        assert "example.org" not in str(command)
        assert command[command.index("-protocol_whitelist") + 1] == "http,tcp"
        formats = command[command.index("-format_whitelist") + 1].split(",")
        assert "mp3" in formats and "hls" not in formats and "concat" not in formats
        client = HTTPConnection(parsed.hostname, parsed.port, timeout=2)
        try:
            client.request("GET", parsed.path, headers={"Range": "bytes=0-"})
            response = client.getresponse()
            assert response.status == 206 and response.read() == b"a"
            assert not response.getheader("Location") and not response.getheader("Set-Cookie")
        finally:
            client.close()

    def fake_run(command: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        read_input(command, kwargs)
        ran_commands.append(command)
        if Path(command[0]).name == "ffprobe":
            return subprocess.CompletedProcess(command, 0, "120.0\n", "")
        return subprocess.CompletedProcess(command, 0, "", "")

    popen_commands: list[list[str]] = []

    class FakePopen:
        def __init__(self, command: list[str], **kwargs: Any) -> None:
            read_input(command, kwargs)
            popen_commands.append(command)
            self._chunks = [b"aac-bytes", b""]
            self.stdout = self

        def read1(self, _size: int) -> bytes:
            return self._chunks.pop(0) if self._chunks else b""

        def close(self) -> None:
            pass

        def poll(self) -> int:
            return 0

        def wait(self, timeout: float) -> int:
            return 0

    monkeypatch.setattr(subprocess, "Popen", FakePopen)

    # 1. Direct loopback enclosure URL is rejected before ffprobe/ffmpeg.
    direct_media = StreamedClipMedia(
        artifact_loader=lambda _eid, _kind: None,
        episode_loader=lambda _eid: {
            "enclosure_url": f"http://127.0.0.1:{loopback_stub.port}/secret.mp3"
        },
        run=fake_run,
    )
    with pytest.raises(ClipSourceUnavailable):
        direct_media.validate(1, 0.0, 5.0)
    with pytest.raises(ClipSourceUnavailable):
        list(direct_media.stream(1, 0.0, 5.0))
    assert ran_commands == []
    assert popen_commands == []
    assert loopback_stub.requests == []

    # 2. Public URL redirecting to loopback is rejected before ffprobe/ffmpeg.
    respx.get("https://media.example.org/evil.mp3").mock(
        return_value=httpx.Response(
            302, headers={"Location": f"http://127.0.0.1:{loopback_stub.port}/internal.mp3"}
        )
    )
    redirect_evil_media = StreamedClipMedia(
        artifact_loader=lambda _eid, _kind: None,
        episode_loader=lambda _eid: {"enclosure_url": "https://media.example.org/evil.mp3"},
        run=fake_run,
    )
    with pytest.raises(ClipSourceUnavailable):
        redirect_evil_media.validate(1, 0.0, 5.0)
    with pytest.raises(ClipSourceUnavailable):
        list(redirect_evil_media.stream(1, 0.0, 5.0))
    assert ran_commands == []
    assert popen_commands == []
    assert loopback_stub.requests == []

    # 3. Public URL redirecting to a public CDN resolves in Python and restricts protocols.
    respx.get("https://media.example.org/good.mp3").mock(
        return_value=httpx.Response(302, headers={"Location": "https://cdn.example.org/final.mp3"})
    )
    cdn = respx.get("https://cdn.example.org/final.mp3").mock(
        return_value=httpx.Response(
            206, content=b"a",
            headers={"Content-Range": "bytes 0-0/1", "Set-Cookie": "cdn_session=ignored"},
        )
    )
    public_media = StreamedClipMedia(
        artifact_loader=lambda _eid, _kind: None,
        episode_loader=lambda _eid: {"enclosure_url": "https://media.example.org/good.mp3"},
        run=fake_run,
    )
    public_media.validate(1, 1.0, 6.0)
    assert len(ran_commands) == 2
    assert len(cdn.calls) == 2  # one probe and one decode, no extra preflight
    chunks = list(public_media.stream(1, 1.0, 6.0))
    assert chunks == [b"aac-bytes"]
    assert len(popen_commands) == 1
    assert len(cdn.calls) == 3
    assert all(call.request.headers["range"] == "bytes=0-" for call in cdn.calls)
    assert loopback_stub.requests == []
