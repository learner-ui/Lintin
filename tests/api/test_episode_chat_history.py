from tests.api.support import seeded_client


def test_chat_history_survives_new_client_and_clear_rejects_stale_writer(tmp_path):
    client = seeded_client(tmp_path)
    url = "/api/episodes/1/chat-history"
    assert client.get(url).json() == {"revision": 0, "messages": []}
    message = {"id": "user-1", "role": "user", "content": "a"}
    saved = client.put(url, json={"revision": 0, "messages": [message]})
    assert saved.status_code == 200
    assert client.get(url).json()["messages"][0]["content"] == "a"
    assert client.get("/api/episodes/2/chat-history").json()["messages"] == []
    cleared = client.put(url, json={"revision": 1, "messages": []})
    assert cleared.status_code == 200
    assert client.put(url, json={"revision": 1, "messages": [message]}).status_code == 409
    assert client.get(url).json()["messages"] == []


def test_history_rejects_other_episode_citations(tmp_path):
    client = seeded_client(tmp_path)
    response = client.put(
        "/api/episodes/1/chat-history",
        json={
            "revision": 0,
            "messages": [
                {
                    "id": "answer",
                    "role": "assistant",
                    "content": "answer",
                    "result": {"answer": "answer", "citations": [{"episode_id": 999}]},
                }
            ],
        },
    )
    assert response.status_code == 422
