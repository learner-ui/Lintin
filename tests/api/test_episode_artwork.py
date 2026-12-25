import sqlite3

from tests.api.support import seeded_client


def test_episode_artwork_reaches_list_detail_and_queue_without_changing_channel(tmp_path):
    client = seeded_client(tmp_path)
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            "UPDATE episodes SET image_url='https://example.test/item.jpg' WHERE id=1"
        )
        connection.execute(
            "UPDATE podcasts SET image_url='https://example.test/channel.jpg' WHERE id=1"
        )
    assert client.put("/api/episodes/1/state", json={"queued": True}).status_code == 200
    for path in [
        "/api/episodes",
        "/api/episodes?state=queued",
        "/api/episodes?scope=catalog&podcast_id=1",
    ]:
        response = client.get(path)
        assert response.status_code == 200
        item = next(row for row in response.json() if row["id"] == 1)
        assert item["episode_image_url"] == "https://example.test/item.jpg"
        assert item["podcast_image_url"] == "https://example.test/channel.jpg"
    response = client.get("/api/episodes/1")
    assert response.status_code == 200
    assert response.json()["episode"]["episode_image_url"] == "https://example.test/item.jpg"
    assert response.json()["episode"]["podcast_image_url"] == "https://example.test/channel.jpg"
