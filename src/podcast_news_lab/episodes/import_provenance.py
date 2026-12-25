"""Import provenance predicates owned by the episode library boundary.

``request_url`` predates an explicit user-request identity.  The legacy
fallback below intentionally recognizes only URLs that identify one concrete
episode/video.  Feed, channel, and podcast URLs remain hidden until a new
request is recorded with ``request_origin='user'``.
"""

from __future__ import annotations

from urllib.parse import parse_qs, urlsplit

from podcast_news_lab.feeds.external import youtube_video_id


def is_legacy_direct_import(source_type: str | None, request_url: str | None) -> bool:
    """Return whether an old request URL is specific enough to keep visible.

    This is a compatibility rule, not a way to infer new user intent.  New
    imports must carry an explicit request origin and identity.
    """

    if not request_url or not request_url.strip():
        return False
    value = request_url.strip()
    parsed = urlsplit(value)
    path = parsed.path.rstrip("/").lower()
    kind = (source_type or "").strip().lower()
    if kind == "youtube":
        return youtube_video_id(value) is not None
    if kind == "xiaoyuzhou":
        return path.startswith("/episode/") and bool(path.removeprefix("/episode/").strip())
    if kind == "apple":
        return bool(parse_qs(parsed.query).get("i", [""])[0].strip())
    if kind == "rss":
        host = (parsed.hostname or "").lower()
        return host.endswith("ximalaya.com") and path.startswith("/sound/")
    return False


def legacy_direct_import_sql() -> str:
    """Return the SQL candidate predicate equivalent to the legacy rule.

    SQLite does not call Python URL parsers while filtering rows.  The
    predicate is deliberately conservative; the Python function above is the
    canonical explanation and unit-test target for the supported shapes.
    """

    return """(
        (im.source_type='youtube' AND (
            (instr(lower(im.request_url), '/watch') > 0
             AND instr(lower(im.request_url), 'v=') > 0)
            OR instr(lower(im.request_url), 'youtu.be/') > 0
        ))
        OR (im.source_type='xiaoyuzhou'
            AND instr(lower(im.request_url), '/episode/') > 0)
        OR (im.source_type='apple'
            AND (instr(lower(im.request_url), '?i=') > 0
                 OR instr(lower(im.request_url), '&i=') > 0))
        OR (im.source_type='rss'
            AND instr(lower(im.request_url), 'ximalaya.com/sound/') > 0)
    )"""
