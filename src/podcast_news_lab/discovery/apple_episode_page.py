"""Read public metadata for an exact Apple episode outside the latest-200 listing."""

from __future__ import annotations

import json
import re
from contextlib import suppress
from html.parser import HTMLParser
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx

MAX_PAGE_BYTES = 2 * 1024 * 1024


class EpisodePageData(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.capture: str | None = None
        self.parts: list[str] = []
        self.documents: dict[str, Any] = {}

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        if tag == "script" and values.get("id") in {"serialized-server-data", "schema:episode"}:
            self.capture = values["id"]
            self.parts = []

    def handle_data(self, data: str) -> None:
        if self.capture:
            self.parts.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag != "script" or not self.capture:
            return
        # A non-JSON script cannot supply identity or media metadata.
        with suppress(ValueError, RecursionError):
            self.documents[self.capture] = json.loads("".join(self.parts))
        self.capture = None
        self.parts = []


def _objects(value: Any):
    # Iterative traversal avoids recursion on provider-controlled document depth.
    pending = [value]
    while pending:
        item = pending.pop()
        if isinstance(item, dict):
            yield item
            pending.extend(item.values())
        elif isinstance(item, list):
            pending.extend(item)


def episode_page_payload(document: str, *, collection_id: str, track_id: str) -> dict[str, Any]:
    parser = EpisodePageData()
    parser.feed(document)
    schema = parser.documents.get("schema:episode", {})
    if not isinstance(schema, dict) or schema.get("@type") != "PodcastEpisode":
        raise ValueError("Apple episode page has no episode schema")
    canonical = urlparse(str(schema.get("url") or ""))
    if (
        canonical.hostname != "podcasts.apple.com"
        or not canonical.path.endswith(f"/id{collection_id}")
        or parse_qs(canonical.query).get("i") != [track_id]
    ):
        raise ValueError("Apple episode page identity did not match")
    for item in _objects(parser.documents.get("serialized-server-data", {})):
        if (
            str(item.get("adamId")) != track_id
            or str(item.get("showAdamId")) != collection_id
            or item.get("entitlementState") != "free"
            or not isinstance(item.get("title"), str)
        ):
            continue
        for enclosure in item.get("mediaEnclosures") or []:
            if not isinstance(enclosure, dict) or "audio" not in (
                enclosure.get("mediaKinds") or []
            ):
                continue
            url = urlparse(str(enclosure.get("streamUrl") or ""))
            if (
                url.scheme not in {"http", "https"}
                or not url.hostname
                or url.username
                or url.password
            ):
                continue
            duration = enclosure.get("duration")
            series = schema.get("partOfSeries") or {}
            return {
                "results": [
                    {
                        "wrapperType": "podcastEpisode",
                        "trackId": track_id,
                        "collectionId": collection_id,
                        "trackName": item["title"],
                        "collectionName": item.get("showTitle") or series.get("name"),
                        "releaseDate": item.get("releaseDate") or schema.get("datePublished"),
                        "description": schema.get("description"),
                        "episodeUrl": url.geturl(),
                        "trackViewUrl": canonical.geturl(),
                        "trackTimeMillis": duration * 1000
                        if isinstance(duration, (int, float))
                        else None,
                        "artworkUrl600": schema.get("thumbnailUrl"),
                    }
                ]
            }
    raise ValueError("Apple episode page has no matching free audio metadata")


def fetch_episode_page(*, collection_id: str, track_id: str, country: str) -> dict[str, Any]:
    if not re.fullmatch(r"\d{1,32}", collection_id) or not re.fullmatch(r"\d{1,32}", track_id):
        raise ValueError("Invalid Apple episode identity")
    if not re.fullmatch(r"[a-zA-Z]{2}", country):
        raise ValueError("Invalid Apple storefront")
    url = f"https://podcasts.apple.com/{country.lower()}/podcast/id{collection_id}?i={track_id}"
    # No cookies, authentication, audio download, or internal Apple API tokens.
    with httpx.stream("GET", url, timeout=20, follow_redirects=True) as response:
        response.raise_for_status()
        if response.url.host != "podcasts.apple.com":
            raise ValueError("Apple episode page redirected outside its public host")
        data = bytearray()
        for chunk in response.iter_bytes():
            data.extend(chunk)
            if len(data) > MAX_PAGE_BYTES:
                raise ValueError("Apple episode page exceeds the metadata size limit")
    return episode_page_payload(
        data.decode("utf-8"), collection_id=collection_id, track_id=track_id
    )
