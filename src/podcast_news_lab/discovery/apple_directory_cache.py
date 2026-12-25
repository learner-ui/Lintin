"""Bounded, short-lived cache for public Apple responses, never credentials."""

from collections import OrderedDict, deque
from concurrent.futures import Future
from threading import Lock
from time import monotonic


class AppleDirectoryBudgetExceeded(RuntimeError):
    pass


class AppleDirectoryCache:
    def __init__(self, *, ttl=300, capacity=64, clock=monotonic, request_limit=20):
        self.ttl, self.capacity, self.clock = ttl, capacity, clock
        self.values = OrderedDict()
        self.pending = {}
        self.lock = Lock()
        self.requests = deque()
        self.request_limit = request_limit

    def get(self, key, fetch):
        with self.lock:
            entry = self.values.get(key)
            if entry and entry[0] > self.clock():
                self.values.move_to_end(key)
                return entry[1]
            future = self.pending.get(key)
            owner = future is None
            if owner:
                now = self.clock()
                while self.requests and self.requests[0] <= now - 60:
                    self.requests.popleft()
                if len(self.requests) >= self.request_limit:
                    raise AppleDirectoryBudgetExceeded("Apple request budget reached; retry later")
                self.requests.append(now)
                future = Future()
                self.pending[key] = future
        if not owner:
            return future.result()
        try:
            result = fetch()
            with self.lock:
                self.values[key] = (self.clock() + self.ttl, result)
                self.values.move_to_end(key)
                while len(self.values) > self.capacity:
                    self.values.popitem(last=False)
            future.set_result(result)
            return result
        except Exception as error:
            future.set_exception(error)
            raise
        finally:
            with self.lock:
                self.pending.pop(key, None)
