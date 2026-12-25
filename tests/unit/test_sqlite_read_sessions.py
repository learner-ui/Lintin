"""Unit tests for Database one-time WAL initialization and read_session sharing."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from unittest.mock import patch

from podcast_news_lab.db import Database


def test_database_runs_wal_pragma_once_and_shares_read_session_connection(tmp_path: Path) -> None:
    db = Database(tmp_path / "session.sqlite3")
    db.migrate()

    real_connect = sqlite3.connect
    opened: list[sqlite3.Connection] = []

    def counting_connect(*args, **kwargs):
        conn = real_connect(*args, **kwargs)
        opened.append(conn)
        return conn

    with patch("podcast_news_lab.db.sqlite3.connect", side_effect=counting_connect):
        fresh_db = Database(tmp_path / "session.sqlite3")
        with fresh_db.connect() as c1:
            assert c1.execute("PRAGMA foreign_keys").fetchone()[0] == 1
            assert c1.execute("PRAGMA busy_timeout").fetchone()[0] == 30000
            assert str(c1.execute("PRAGMA journal_mode").fetchone()[0]).lower() == "wal"
        assert fresh_db._wal_initialized is True
        assert len(opened) == 1

        # A read_session shares a single underlying sqlite3.Connection across nested connect()
        # blocks while isolating transaction() writes onto their own connection.
        with fresh_db.read_session() as shared:
            with fresh_db.connect() as borrowed_a:
                assert borrowed_a is shared
                borrowed_a.execute("SELECT 1").fetchone()
            with fresh_db.connect() as borrowed_b:
                assert borrowed_b is shared
                borrowed_b.execute("SELECT 1").fetchone()
            with fresh_db.transaction() as write_conn:
                assert write_conn is not shared
                write_conn.execute(
                    "INSERT INTO podcasts(title, feed_url, resolved_at) "
                    "VALUES ('Tx', 'https://tx.example/rss.xml', '2026-11-18T00:00:00Z')"
                )
            with fresh_db.connect() as borrowed_c:
                assert borrowed_c is shared
                row = borrowed_c.execute(
                    "SELECT title FROM podcasts WHERE feed_url='https://tx.example/rss.xml'"
                ).fetchone()
                assert row["title"] == "Tx"

        # 1 standalone connect + 1 read_session + 1 transaction = 3 total connections
        assert len(opened) == 3
