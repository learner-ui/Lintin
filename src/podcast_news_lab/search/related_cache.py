"""Small content-addressed cache for deterministic local episode rankings."""

from __future__ import annotations

import hashlib
import json
from collections import OrderedDict
from collections.abc import Mapping, Sequence
from itertools import chain
from threading import RLock
from typing import Any

from podcast_news_lab.search.related import RelatedEpisodeScore, rank_related_episodes

_rankings: OrderedDict[bytes, tuple[RelatedEpisodeScore, ...]] = OrderedDict()
_ranking_lock = RLock()


def _ranking_fingerprint(
    target: Mapping[str, Any],
    candidates: Sequence[Mapping[str, Any]],
    limit: int,
) -> bytes:
    digest = hashlib.sha256(str(limit).encode("ascii"))
    # Length framing avoids JSON-escaping every full description, while keeping
    # field boundaries, types, nulls, ordering and complete content unambiguous.
    for row in chain((target,), candidates):
        for field in ("id", "podcast_id", "title", "description"):
            value = row.get(field)
            if isinstance(value, str):
                tag, encoded = b"s", value.encode("utf-8")
            elif type(value) is int:
                tag, encoded = b"i", str(value).encode("ascii")
            else:
                tag = b"j"
                encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()
            digest.update(tag + len(encoded).to_bytes(8, "big"))
            digest.update(encoded)
    return digest.digest()


def cached_rank_related_episodes(
    target: Mapping[str, Any],
    candidates: Sequence[Mapping[str, Any]],
    *,
    limit: int = 8,
) -> tuple[RelatedEpisodeScore, ...]:
    if limit < 1:
        return ()
    if limit > 64:
        return rank_related_episodes(target, candidates, limit=limit)
    # Keep order, membership and every field read by the ranker in the identity.
    # SQL rows are still fetched afresh; no database snapshot is retained here.
    key = _ranking_fingerprint(target, candidates, limit)
    with _ranking_lock:
        if key not in _rankings:
            result = rank_related_episodes(target, candidates, limit=limit)
            _rankings[key] = result
            while len(_rankings) > 8:
                _rankings.popitem(last=False)
        _rankings.move_to_end(key)
        # Scores and their nested hit collections are immutable.
        return _rankings[key]
