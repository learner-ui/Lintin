from pathlib import Path

import pytest

from podcast_news_lab.db import Database
from podcast_news_lab.feeds.rss import parse_rss_bytes
from podcast_news_lab.search.public_corpus_store import SQLitePublicCorpusStore


def feed(art: str = ""):
    return parse_rss_bytes(
        f"""<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"
        xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Artwork</title>
        <itunes:image href="https://example.test/podcast.jpg"/>
        <item><title>Episode</title><guid>one</guid><pubDate>Wed, 16 Sep 2026 08:00:00 GMT</pubDate>
        <enclosure url="https://example.test/audio.mp3" type="audio/mpeg"/>{art}</item>
        </channel></rss>""".encode(),
        "https://example.test/feed.xml",
        10,
    )


@pytest.mark.parametrize(
    "art,expected",
    [
        ('<itunes:image href="/episode.jpg"/>', "https://example.test/episode.jpg"),
        ('<media:thumbnail url="https://cdn.test/episode.jpg"/>', "https://cdn.test/episode.jpg"),
        ('<itunes:image href="javascript:alert(1)"/>', None),
        ('<itunes:image href="https://[invalid/image.jpg"/>', None),
        ('<itunes:image href="https://user:secret@example.test/image"/>', None),
        ('<description><![CDATA[<img src="https://example.test/ad.jpg">]]></description>', None),
        ("", None),
    ],
)
def test_item_artwork_is_separate_from_channel_artwork(art, expected):
    result = feed(art)
    assert result.podcast.image_url == "https://example.test/podcast.jpg"
    assert result.episodes[0].image_url == expected


@pytest.mark.parametrize("public", [False, True])
def test_artwork_refresh_preserves_identity_state_and_last_known_cover(tmp_path: Path, public):
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    assert database.migrate() == []

    def save(result):
        if public:
            SQLitePublicCorpusStore(database).sync_catalog(
                result, processing_policy="metadata_only"
            )
        else:
            database.upsert_episodes(database.upsert_podcast(result.podcast), result.episodes)

    original = feed('<itunes:image href="/one.jpg"/>')
    changed = feed('<itunes:image href="/two.jpg"/>')
    assert original.episodes[0].rss_item_hash != changed.episodes[0].rss_item_hash
    save(original)
    with database.connect() as connection:
        first = dict(connection.execute("SELECT * FROM episodes").fetchone())
    save(changed)
    save(feed())
    with database.connect() as connection:
        rows = connection.execute("SELECT * FROM episodes").fetchall()
        assert len(rows) == 1
        assert rows[0]["id"] == first["id"]
        assert rows[0]["image_url"] == "https://example.test/two.jpg"
        assert connection.execute("SELECT COUNT(*) FROM artifacts").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM ai_runs").fetchone()[0] == 0
