from __future__ import annotations

import hashlib
import re
import unicodedata
from datetime import datetime
from pathlib import Path
from urllib.parse import unquote, urlsplit

FORBIDDEN = re.compile(r"[\x00-\x1f\x7f/\\:*?\"<>|]+")
WHITESPACE = re.compile(r"\s+")
KNOWN_AUDIO_EXTENSIONS = {".mp3", ".m4a", ".mp4", ".aac", ".wav", ".ogg", ".opus", ".flac"}


def sanitize_filename(value: str, max_chars: int = 90) -> str:
    normalized = unicodedata.normalize("NFKC", value)
    normalized = FORBIDDEN.sub("-", normalized)
    normalized = WHITESPACE.sub(" ", normalized).strip(" .-_")
    if not normalized:
        normalized = "untitled"
    return normalized[:max_chars].rstrip(" .-_") or "untitled"


def extension_from_url(url: str, content_type: str | None = None) -> str:
    suffix = Path(unquote(urlsplit(url).path)).suffix.lower()
    if suffix in KNOWN_AUDIO_EXTENSIONS:
        return suffix
    mapping = {
        "audio/mpeg": ".mp3",
        "audio/mp4": ".m4a",
        "audio/x-m4a": ".m4a",
        "audio/aac": ".aac",
        "audio/ogg": ".ogg",
        "audio/opus": ".opus",
        "audio/flac": ".flac",
        "audio/wav": ".wav",
    }
    return mapping.get((content_type or "").split(";", 1)[0].lower(), ".m4a")


def episode_filename(
    published_at: str | datetime,
    episode_key: str,
    title: str,
    enclosure_url: str,
    content_type: str | None = None,
) -> str:
    published = (
        datetime.fromisoformat(published_at) if isinstance(published_at, str) else published_at
    )
    short_key = hashlib.sha256(episode_key.encode()).hexdigest()[:10]
    safe_title = sanitize_filename(title)
    extension = extension_from_url(enclosure_url, content_type)
    return f"{published.date().isoformat()}__{short_key}__{safe_title}{extension}"
