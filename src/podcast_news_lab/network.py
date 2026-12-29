"""Shared outbound URL validation, DNS pinning, and redirect-safe HTTP helpers."""

from __future__ import annotations

import ipaddress
import socket
import sys
from collections.abc import Callable, Iterator, Mapping
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from typing import Any
from urllib.parse import SplitResult, urljoin, urlsplit

import httpcore
import httpx

MAX_OUTBOUND_REDIRECTS = 6
ALLOWED_OUTBOUND_SCHEMES = frozenset({"http", "https"})
ALLOWED_OUTBOUND_PORTS = frozenset({None, 80, 443})
_MACOS_FAKE_IP_NETWORK = ipaddress.ip_network("198.18.0.0/15")
_SIIT_IPV4_TRANSLATED_V6_NETWORK = ipaddress.ip_network("::ffff:0:0:0/96")
_NAT64_V6_NETWORK = ipaddress.ip_network("64:ff9b::/96")
_REDIRECT_STATUS_CODES = frozenset({301, 302, 303, 307, 308})
_ORIGINAL_HTTPX_CLIENT = httpx.Client


class OutboundURLRejected(ValueError):
    """Raised when an outbound URL violates public-network SSRF guardrails."""


@dataclass(frozen=True)
class ValidatedOutboundURL:
    url: str
    scheme: str
    hostname: str
    port: int
    addresses: tuple[str, ...]


def _unwrap_ip(address: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address:
    raw = address.split("%", 1)[0]
    resolved = ipaddress.ip_address(raw)
    if resolved.version == 6:
        if resolved.ipv4_mapped is not None:
            return resolved.ipv4_mapped
        if resolved in _SIIT_IPV4_TRANSLATED_V6_NETWORK or resolved in _NAT64_V6_NETWORK:
            return ipaddress.IPv4Address(int(resolved) & 0xFFFFFFFF)
    return resolved


def _is_ip_literal(hostname: str) -> bool:
    try:
        ipaddress.ip_address(hostname.split("%", 1)[0])
        return True
    except ValueError:
        return False


def _is_allowed_ip(address: str, *, scheme: str, hostname: str) -> bool:
    try:
        mapped = _unwrap_ip(address)
    except ValueError:
        return False
    if mapped.is_global and not mapped.is_multicast:
        return True
    # macOS TUN proxies resolve public hostnames into the RFC 2544 fake-IP
    # range (including their IPv6 mapping). Keep TLS hostname verification;
    # never admit literal/private addresses or plain HTTP via this exception.
    if _is_ip_literal(hostname):
        return False
    return sys.platform == "darwin" and scheme == "https" and mapped in _MACOS_FAKE_IP_NETWORK


def validate_outbound_url_syntax(url: str) -> SplitResult:
    """Validate URL scheme, host syntax, credentials, port, and literal IP safety."""
    if not isinstance(url, str) or not url or any(ord(ch) < 32 or ord(ch) == 127 for ch in url):
        raise OutboundURLRejected("Use a public HTTP or HTTPS URL without credentials")
    try:
        # Catch malformed authorities before dispatch. Pin the same ASCII host
        # HTTPX passes to the transport, including for internationalized names.
        raw = urlsplit(url)
        port = raw.port
        parsed = urlsplit(str(httpx.URL(url)))
        hostname = parsed.hostname or ""
    except (ValueError, httpx.InvalidURL) as exc:
        raise OutboundURLRejected("Use a public HTTP or HTTPS URL without credentials") from exc
    if (
        parsed.scheme not in ALLOWED_OUTBOUND_SCHEMES
        or not raw.hostname
        or not hostname
        or "@" in raw.netloc
        or "%" in hostname
        or "\\" in raw.netloc
        or port not in ALLOWED_OUTBOUND_PORTS
    ):
        raise OutboundURLRejected("Use a public HTTP or HTTPS URL without credentials")

    normalized_host = hostname.rstrip(".")
    if (
        not normalized_host
        or normalized_host == "localhost"
        or normalized_host.endswith(".localhost")
    ):
        raise OutboundURLRejected("Outbound requests require a public network address")

    if _is_ip_literal(hostname):
        if not _is_allowed_ip(hostname, scheme=parsed.scheme, hostname=hostname):
            raise OutboundURLRejected("Outbound requests require a public network address")
    elif "." not in normalized_host:
        raise OutboundURLRejected("Outbound requests require a public network address")

    return parsed


def validate_outbound_url(url: str, *, resolve_dns: bool = True) -> ValidatedOutboundURL:
    """Validate that ``url`` targets a public HTTP/HTTPS endpoint and (optionally) resolve DNS."""
    parsed = validate_outbound_url_syntax(url)
    scheme = parsed.scheme.lower()
    hostname = (parsed.hostname or "").lower()
    port = parsed.port or (443 if scheme == "https" else 80)

    if not resolve_dns:
        return ValidatedOutboundURL(
            url=url,
            scheme=scheme,
            hostname=hostname,
            port=port,
            addresses=(),
        )

    try:
        infos = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    except UnicodeError as exc:
        raise OutboundURLRejected("Invalid outbound hostname") from exc
    if not infos:
        raise OutboundURLRejected("Outbound requests require a public network address")

    addresses: list[str] = []
    seen: set[str] = set()
    for item in infos:
        address = str(item[4][0])
        if not _is_allowed_ip(address, scheme=scheme, hostname=hostname):
            raise OutboundURLRejected("Outbound requests require a public network address")
        if address not in seen:
            seen.add(address)
            addresses.append(address)

    return ValidatedOutboundURL(
        url=url,
        scheme=scheme,
        hostname=hostname,
        port=port,
        addresses=tuple(addresses),
    )


class _PinnedNetworkBackend(httpcore.SyncBackend):
    """Connect only to pre-validated public IPs and verify the connected peer address."""

    def __init__(self, pinned: dict[tuple[str, int], ValidatedOutboundURL]) -> None:
        self._pinned = pinned

    def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Any = None,
    ) -> httpcore.NetworkStream:
        key = (host.lower(), port)
        target = self._pinned.get(key)
        if target is None:
            raise OutboundURLRejected("Missing validated network address")

        last_exc: Exception | None = None
        for ip in target.addresses:
            try:
                stream = super().connect_tcp(
                    ip,
                    port,
                    timeout=timeout,
                    local_address=local_address,
                    socket_options=socket_options,
                )
            except (httpcore.ConnectError, httpcore.ConnectTimeout, OSError) as exc:
                last_exc = exc
                continue
            try:
                peer = stream.get_extra_info("server_addr")
                if (
                    not isinstance(peer, tuple)
                    or len(peer) < 2
                    or peer[1] != port
                    or _unwrap_ip(peer[0]) != _unwrap_ip(ip)
                ):
                    raise ValueError("Unexpected peer address")
            except (ValueError, OSError, TypeError, AttributeError) as exc:
                stream.close()
                raise OutboundURLRejected("Could not verify the connected peer") from exc
            return stream

        if last_exc is not None:
            raise last_exc
        raise OutboundURLRejected("Outbound requests require a public network address")


def _build_validated_transport(
    pinned: dict[tuple[str, int], ValidatedOutboundURL],
) -> httpx.HTTPTransport:
    transport = httpx.HTTPTransport(trust_env=False)
    transport._pool._network_backend = _PinnedNetworkBackend(pinned)
    return transport


@contextmanager
def open_validated_stream(
    url: str,
    *,
    method: str = "GET",
    headers: Mapping[str, str] | None = None,
    timeout: float | httpx.Timeout = 30.0,
    max_redirects: int = MAX_OUTBOUND_REDIRECTS,
    validator: Callable[[str], ValidatedOutboundURL | None] = validate_outbound_url,
    client_factory: Callable[..., httpx.Client] = httpx.Client,
    transport: httpx.BaseTransport | None = None,
) -> Iterator[tuple[httpx.Response, str]]:
    """Open a streaming HTTP response after validating the initial URL and every redirect hop."""
    pinned: dict[tuple[str, int], ValidatedOutboundURL] = {}
    client_kwargs: dict[str, Any] = {
        "timeout": timeout,
        "follow_redirects": False,
        "trust_env": False,
    }
    if transport is not None:
        client_kwargs["transport"] = transport
    elif client_factory is _ORIGINAL_HTTPX_CLIENT:
        client_kwargs["transport"] = _build_validated_transport(pinned)

    current_url = url
    with ExitStack() as stack:
        client = stack.enter_context(client_factory(**client_kwargs))
        for hop in range(max_redirects + 1):
            validated = validator(current_url)
            if isinstance(validated, ValidatedOutboundURL) and validated.addresses:
                pinned[(validated.hostname, validated.port)] = validated
            response = stack.enter_context(
                client.stream(method, current_url, headers=dict(headers) if headers else None)
            )
            if response.status_code in _REDIRECT_STATUS_CODES:
                location = response.headers.get("location", "").strip()
                if not location:
                    raise OutboundURLRejected("Redirect response missing Location header")
                if hop >= max_redirects:
                    raise OutboundURLRejected("Outbound URL redirects too many times")
                response.close()
                try:
                    current_url = urljoin(current_url, location)
                except ValueError as exc:
                    raise OutboundURLRejected("Invalid redirect destination") from exc
                continue
            yield response, current_url
            return
    raise OutboundURLRejected("Outbound URL redirects too many times")


def resolve_outbound_url(
    url: str,
    *,
    timeout: float | httpx.Timeout = 15.0,
    max_redirects: int = MAX_OUTBOUND_REDIRECTS,
    validator: Callable[[str], ValidatedOutboundURL | None] = validate_outbound_url,
    client_factory: Callable[..., httpx.Client] = httpx.Client,
    transport: httpx.BaseTransport | None = None,
) -> str:
    """Validate ``url`` and follow public HTTP redirects in Python, returning the final URL."""
    headers = {
        "User-Agent": "podcast-news-lab/0.1",
        "Range": "bytes=0-0",
    }
    with open_validated_stream(
        url,
        method="GET",
        headers=headers,
        timeout=timeout,
        max_redirects=max_redirects,
        validator=validator,
        client_factory=client_factory,
        transport=transport,
    ) as (_response, final_url):
        return final_url
