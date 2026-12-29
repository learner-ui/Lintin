"""The hosted decoder receives a narrow, short-lived seekable input."""

import asyncio
import socket
from http.client import HTTPConnection, RemoteDisconnected
from urllib.parse import urlsplit

import httpx
import pytest
import respx
from starlette.requests import ClientDisconnect

from podcast_news_lab.audio.clip_input import clip_input
from podcast_news_lab.library.clip_api import _ClipResponse
from podcast_news_lab.library.clip_stream import ClipPlayback, ClipSourceInvalid
from podcast_news_lab.network import OutboundURLRejected


@respx.mock
def test_seek_checks_each_destination_and_shuts_down_the_listener(monkeypatch):
    lookups = []
    resolve = socket.getaddrinfo

    def lookup(host, port, *args, **kwargs):
        if host == "127.0.0.1":
            return resolve(host, port, *args, **kwargs)
        assert host == "cdn.example.com"
        lookups.append(host)
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]

    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    url = "https://cdn.example.com/episode.mp3"
    route = respx.get(url).mock(
        side_effect=[
            httpx.Response(206, content=b"abc", headers={"Content-Range": "bytes 0-2/3"}),
            httpx.Response(302, headers={"location": "http://localhost/private"}),
        ]
    )
    with pytest.raises(OutboundURLRejected), clip_input(url) as source:
        address = urlsplit(source)
        assert address.hostname == "127.0.0.1" and address.port
        client = HTTPConnection(address.hostname, address.port, timeout=2)
        try:
            for path, headers in (("/other", {}), (address.path, {"Host": "unrelated.example"})):
                client.request("GET", path, headers=headers)
                assert client.getresponse().status == 404
            client.request("GET", address.path, headers={"Range": "bytes=0-"})
            assert client.getresponse().read() == b"abc"
            client.request("GET", address.path, headers={"Range": "bytes=2-"})
            with pytest.raises(RemoteDisconnected):
                client.getresponse()
        finally:
            client.close()
    assert len(lookups) == 2 and route.call_count == 2
    with pytest.raises(ConnectionRefusedError):
        socket.create_connection((address.hostname, address.port), timeout=1)


def test_playback_closes_primed_stream_when_initial_client_write_fails():
    closed = []

    def decoder():
        try:
            yield b"first"
            pytest.fail("Decoder continued after the client disconnected")
        finally:
            closed.append(True)

    async def disconnected(_message):
        raise OSError("client disconnected")

    response = _ClipResponse(ClipPlayback(decoder()))
    assert not closed
    with pytest.raises(ClientDisconnect):
        asyncio.run(response({"type": "http", "asgi": {"spec_version": "2.4"}}, None, disconnected))
    assert closed == [True]


def test_an_empty_decoder_cannot_start_a_success_response():
    with pytest.raises(ClipSourceInvalid):
        ClipPlayback(chunk for chunk in ())
