from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from urllib.parse import urlparse

import httpx
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_exponential_jitter

APPLE_ID_PATTERN = re.compile(r"(?:^|/)id(?P<id>\d+)(?:$|[/?#])")
APPLE_LOOKUP_URL = "https://itunes.apple.com/lookup"


class AppleLookupError(RuntimeError):
    """Apple Lookup returned an unusable podcast result."""


@dataclass(frozen=True)
class AppleResolution:
    collection_id: str
    feed_url: str
    title: str
    author: str | None
    resolved_at: datetime
    raw_json: str


def extract_collection_id(value: str) -> str:
    stripped = value.strip()
    if stripped.isdigit():
        return stripped
    parsed = urlparse(stripped)
    match = APPLE_ID_PATTERN.search(parsed.path + (f"/{parsed.query}" if parsed.query else ""))
    if not match:
        raise ValueError(f"Apple podcast collection ID not found in URL: {value}")
    return match.group("id")


def validate_lookup_payload(payload: object, expected_id: str) -> AppleResolution:
    if not isinstance(payload, dict):
        raise AppleLookupError("Apple Lookup payload is not an object")
    if payload.get("resultCount") != 1:
        raise AppleLookupError(f"Apple Lookup resultCount was {payload.get('resultCount')!r}")
    results = payload.get("results")
    if not isinstance(results, list) or len(results) != 1 or not isinstance(results[0], dict):
        raise AppleLookupError("Apple Lookup results must contain exactly one object")
    result = results[0]
    if str(result.get("collectionId")) != expected_id:
        raise AppleLookupError("Apple Lookup collectionId did not match the requested ID")
    if result.get("kind") != "podcast" and result.get("wrapperType") != "track":
        raise AppleLookupError("Apple Lookup result was not a podcast")
    feed_url = result.get("feedUrl")
    if not isinstance(feed_url, str) or not feed_url.startswith(("http://", "https://")):
        raise AppleLookupError("Apple Lookup result has no valid feedUrl")
    title = result.get("collectionName")
    if not isinstance(title, str) or not title.strip():
        raise AppleLookupError("Apple Lookup result has no collectionName")
    return AppleResolution(
        collection_id=expected_id,
        feed_url=feed_url,
        title=title.strip(),
        author=result.get("artistName") if isinstance(result.get("artistName"), str) else None,
        resolved_at=datetime.now(UTC),
        raw_json=json.dumps(payload, ensure_ascii=False, sort_keys=True),
    )


@retry(
    retry=retry_if_exception_type((httpx.TransportError, httpx.TimeoutException)),
    wait=wait_exponential_jitter(initial=1, max=10),
    stop=stop_after_attempt(4),
    reraise=True,
)
def resolve_apple_url(value: str, timeout_seconds: float = 30) -> AppleResolution:
    collection_id = extract_collection_id(value)
    with httpx.Client(follow_redirects=True, timeout=timeout_seconds) as client:
        response = client.get(
            APPLE_LOOKUP_URL,
            params={"id": collection_id, "entity": "podcast"},
            headers={"User-Agent": "podcast-news-lab/0.1"},
        )
        response.raise_for_status()
        return validate_lookup_payload(response.json(), collection_id)


def is_apple_url(value: str) -> bool:
    host = (urlparse(value).hostname or "").lower()
    return host == "podcasts.apple.com" or (value.strip().isdigit())
