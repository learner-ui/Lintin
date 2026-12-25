from __future__ import annotations

from podcast_news_lab.download.filenames import episode_filename, sanitize_filename


def test_filename_is_cross_platform_safe() -> None:
    cleaned = sanitize_filename(' A/B:C*D?"E<F>G| \n ')
    assert cleaned == "A-B-C-D-E-F-G"
    assert not any(character in cleaned for character in '/\\:*?"<>|')


def test_episode_filename_is_stable() -> None:
    first = episode_filename(
        "2026-06-03T08:00:00+08:00",
        "guid-123",
        "节目：早咖啡",
        "https://example.com/audio.mp3?token=x",
    )
    second = episode_filename(
        "2026-06-03T08:00:00+08:00",
        "guid-123",
        "节目：早咖啡",
        "https://example.com/audio.mp3?token=y",
    )
    assert first == second
    assert first.startswith("2026-06-03__")
    assert first.endswith(".mp3")
