"""Bounded operational playback traces, without media content or URLs."""

from __future__ import annotations

import json
import logging
import threading
import time
from collections import OrderedDict, deque
from collections.abc import Mapping

from podcast_news_lab.accounts.actor import current_user_id


class PlaybackDiagnostics:
    def __init__(self) -> None:
        self._recent: OrderedDict[int, deque[float]] = OrderedDict()
        self._lock = threading.Lock()
        self._logger = logging.getLogger(__name__)

    def record(self, event: Mapping[str, object]) -> None:
        user_id = current_user_id()
        now = time.monotonic()
        with self._lock:
            recent = self._recent.setdefault(user_id, deque())
            while recent and recent[0] < now - 300:
                recent.popleft()
            if len(recent) >= 80:
                return
            recent.append(now)
            self._recent.move_to_end(user_id)
            while len(self._recent) > 128:
                self._recent.popitem(last=False)
        # The HTTP boundary accepts enums/numbers/UUID only. Neither credentials,
        # source URL, title nor transcript can reach this log through this route.
        self._logger.warning(
            "playback_transition %s", json.dumps({"actor": user_id, **event}, separators=(",", ":"))
        )
