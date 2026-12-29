"""Which requests a hosted visitor may make without a session (ADR 0001 游客预览).

Default deny: ``RequireSession`` consults this matcher only after a session check
fails, and every allowed path is a read of the explicit public projection. Write
methods, personal endpoints and unknown paths never match, so a guest cannot fall
through to the local-owner semantics of ``current_actor()``.
"""

from __future__ import annotations

import re

READ_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})

_EXACT_PATHS = frozenset(
    {
        "/api/public/home",
        "/api/public/samples",
        "/api/public/sitemap",
        "/api/public/config",
        # Discovery reads with no personal semantics: public-corpus rankings and
        # editorial collections. ``/api/discovery/home`` stays member-only because
        # its for-you rail reads follows; guests use /api/public/home instead.
        "/api/discovery/podcasts",
        "/api/discovery/episodes",
        "/api/discovery/collections",
    }
)

# Query strings never appear in the ASGI scope path; ``/api/public/search`` matches
# by prefix so ``?q=`` stays out of the allowlist decision itself.
_PREFIX_PATHS = ("/api/public/search",)
_PARAMETERIZED = (
    re.compile(r"/api/public/episodes/([0-9]+)(?:/related|/metadata|/translations)?"),
    re.compile(r"/api/public/podcasts/([0-9]+)(?:/episodes)?"),
    re.compile(r"/api/discovery/collections/([A-Za-z0-9_-]+)"),
    re.compile(r"/api/discovery/podcasts/([0-9]+)/episodes"),
    # Visible publisher audio, including same-origin Range playback (?stream=1)
    # for iOS gain control. Explicit offline downloads (?relay=1) stay member-only.
    re.compile(r"/api/episodes/([0-9]+)/audio"),
)


def is_public_read(path: str, method: str) -> bool:
    """True only for the allowlisted guest reads; everything else stays behind login."""

    if method not in READ_METHODS:
        return False
    if path in _EXACT_PATHS:
        return True
    if path == _PREFIX_PATHS[0]:
        return True
    return any(pattern.fullmatch(path) for pattern in _PARAMETERIZED)
