"""Episode-local chat snapshots with optimistic concurrency and clear tombstones."""

from __future__ import annotations

import json

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.db import Database


class ChatHistoryConflict(ValueError):
    pass


class EpisodeChatHistoryStore:
    def __init__(self, database: Database):
        self.database = database

    def read(self, episode_id: int) -> dict:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT revision, messages_json FROM episode_chat_history "
                "WHERE user_id=? AND episode_id=?",
                (current_user_id(), episode_id),
            ).fetchone()
        if row:
            return {"revision": row[0], "messages": json.loads(row[1])}
        return {"revision": 0, "messages": []}

    def write(self, episode_id: int, revision: int, messages: list[dict]) -> dict:
        user_id = current_user_id()
        with self.database.transaction() as connection:
            connection.execute(
                "INSERT OR IGNORE INTO episode_chat_history(user_id, episode_id) VALUES (?, ?)",
                (user_id, episode_id),
            )
            changed = connection.execute(
                "UPDATE episode_chat_history SET revision=revision+1, messages_json=? "
                "WHERE user_id=? AND episode_id=? AND revision=?",
                (json.dumps(messages, ensure_ascii=False), user_id, episode_id, revision),
            ).rowcount
            if changed != 1:
                raise ChatHistoryConflict("聊天记录已在其他页面改变，请重新打开后继续。")
        return {"revision": revision + 1, "messages": messages}
