"""Bridge an audited blocking provider into an incremental, cancellable HTTP stream."""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import json
import queue
import threading
import time
from collections.abc import AsyncIterator, Callable
from typing import Any

from podcast_news_lab.ask.episode_context import EpisodeChatUnavailable


async def answer_events(
    run: Callable[[Callable[[dict[str, Any]], None]], dict[str, Any]],
) -> AsyncIterator[str]:
    events: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=64)
    cancelled = threading.Event()
    loop = asyncio.get_running_loop()
    wakeup = asyncio.Event()
    worker_done = False

    def notify() -> None:
        with contextlib.suppress(RuntimeError):
            loop.call_soon_threadsafe(wakeup.set)

    def emit(event: dict[str, Any]) -> None:
        while not cancelled.is_set():
            try:
                events.put(event, timeout=0.1)
                notify()
                return
            except queue.Full:
                continue
        raise InterruptedError("Episode chat stream cancelled by the client")

    def worker() -> None:
        nonlocal worker_done
        try:
            result = run(emit)
            emit({"type": "done", "result": result})
        except InterruptedError:
            pass
        except EpisodeChatUnavailable as exc:
            if not cancelled.is_set():
                emit({"type": "error", "message": str(exc)})
        except Exception:
            # Provider diagnostics remain in ai_runs; never forward raw provider errors.
            if not cancelled.is_set():
                emit({"type": "error", "message": "回答未能完成，请重试。"})
        finally:
            worker_done = True
            notify()

    # The worker saves chat history, so it must keep the requesting user's context.
    context = contextvars.copy_context()
    thread = threading.Thread(
        target=context.run, args=(worker,), name="episode-chat-stream", daemon=True
    )
    thread.start()
    last_sent = time.monotonic()
    try:
        while True:
            wakeup.clear()
            try:
                event = events.get_nowait()
            except queue.Empty:
                if (worker_done or not thread.is_alive()) and events.empty():
                    break
                if not events.empty():
                    continue
                elapsed = time.monotonic() - last_sent
                if elapsed >= 10:
                    # SSE comments keep idle proxies alive while the provider thinks.
                    yield ": keep-alive\n\n"
                    last_sent = time.monotonic()
                    elapsed = 0.0
                if not events.empty() or worker_done or not thread.is_alive():
                    continue
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(wakeup.wait(), timeout=max(0.01, 10 - elapsed))
                continue
            yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
            last_sent = time.monotonic()
            if event["type"] in {"done", "error"}:
                break
    finally:
        cancelled.set()
