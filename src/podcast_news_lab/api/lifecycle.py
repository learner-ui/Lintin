"""Small, explicit FastAPI lifespan composition without a DI framework."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI

ShutdownCallback = Callable[[], None]


def create_lifespan(shutdown_callbacks: Sequence[ShutdownCallback]):
    callbacks = tuple(shutdown_callbacks)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> Any:
        try:
            yield
        finally:
            for callback in reversed(callbacks):
                callback()

    return lifespan
