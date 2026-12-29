"""HTTP boundary for persisted episode conversations; never invokes a provider."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from podcast_news_lab.ask.history_store import ChatHistoryConflict, EpisodeChatHistoryStore


class ChatMessage(BaseModel):
    id: str = Field(min_length=1, max_length=100)
    role: Literal["user", "assistant"]
    content: str = Field(max_length=100000)
    result: dict | None = None
    incomplete: bool = False


class ChatSnapshot(BaseModel):
    revision: int = Field(ge=0)
    messages: list[ChatMessage] = Field(max_length=2000)


def create_chat_history_router(store: EpisodeChatHistoryStore) -> APIRouter:
    router = APIRouter()

    @router.get("/api/episodes/{episode_id:int}/chat-history")
    def history(episode_id: int):
        return store.read(episode_id)

    @router.put("/api/episodes/{episode_id:int}/chat-history")
    def save(episode_id: int, snapshot: ChatSnapshot):
        messages = [message.model_dump(exclude_none=True) for message in snapshot.messages]
        for message in messages:
            if message["role"] == "assistant":
                result = message.get("result")
                if not result or result.get("answer") != message["content"]:
                    raise HTTPException(422, "回答内容无效")
                if any(c.get("episode_id") != episode_id for c in result.get("citations", [])):
                    raise HTTPException(422, "引用不属于当前单集")
        try:
            return store.write(episode_id, snapshot.revision, messages)
        except ChatHistoryConflict as exc:
            raise HTTPException(409, str(exc)) from exc

    return router
