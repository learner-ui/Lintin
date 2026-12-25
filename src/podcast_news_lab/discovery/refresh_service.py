"""One bounded refresh tick, with source isolation and durable failure backoff."""

from collections.abc import Callable
from datetime import UTC, datetime

from podcast_news_lab.discovery.refresh_store import DiscoveryRefreshStore


class DiscoveryRefreshService:
    def __init__(self, store: DiscoveryRefreshStore, refresh: Callable, clock=None):
        self.store = store
        self.refresh = refresh
        self.clock = clock or (lambda: datetime.now(UTC).timestamp())

    def tick(self):
        results = []
        with self.store.lock() as acquired:
            if not acquired:
                return [{"status": "already_running"}]
            state = self.store.load()
            for source in self.store.sources():
                key = f"{source['provider']}:{source['scope']}"
                previous = state.get(key, {})
                now = self.clock()
                if previous.get("status") == "running":
                    # We hold the lock, so the worker that started this source was killed
                    # (the unit's time limit). Count it as a failure and back off from now;
                    # otherwise it is retried first on every tick and starves the sources
                    # after it.
                    failures = min(int(previous.get("failures", 0)) + 1, 10)
                    previous = state[key] = {
                        **previous,
                        "status": "failed",
                        "failures": failures,
                        "error_type": "Interrupted",
                        "next_attempt": now + min(900 * 2 ** (failures - 1), 21600),
                    }
                    self.store.save(state)
                expires = source.get("expires_at")
                due = datetime.fromisoformat(expires).timestamp() if expires else 0
                changed = source.get("revision") is not None and source["revision"] != previous.get(
                    "revision"
                )
                if not changed and now < max(due, previous.get("next_attempt", 0)):
                    results.append({"source": key, "status": "not_due"})
                    continue
                # Persist before IO. A killed worker releases flock; its next
                # tick waits at most 15 minutes instead of retrying in a loop.
                state[key] = {
                    **previous,
                    "status": "running",
                    "next_attempt": now + 900,
                    "revision": source.get("revision"),
                }
                self.store.save(state)
                try:
                    outcome = self.refresh(source)
                except Exception as exc:  # noqa: BLE001 - independent source failure
                    failures = min(int(previous.get("failures", 0)) + 1, 10)
                    state[key] = {
                        "status": "failed",
                        "failures": failures,
                        "last_attempt": now,
                        "error_type": type(exc).__name__,
                        "next_attempt": self.clock() + min(900 * 2 ** (failures - 1), 21600),
                    }
                else:
                    state[key] = {
                        "status": "succeeded",
                        "failures": 0,
                        "last_attempt": now,
                        "next_attempt": self.clock() + source.get("interval_seconds", 21600),
                    }
                    if source["provider"] == "editorial" and outcome is not None:
                        state[key]["outcome"] = outcome
                if source.get("revision") is not None:
                    state[key]["revision"] = source["revision"]
                self.store.save(state)
                results.append({"source": key, **state[key]})
        return results
