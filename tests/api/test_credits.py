import pytest
from fastapi.testclient import TestClient

from podcast_news_lab.accounts.credits_store import CreditsStore, InsufficientCreditsError
from podcast_news_lab.api.app import create_app
from podcast_news_lab.db import Database


@pytest.fixture
def credits_env(tmp_path):
    db_path = tmp_path / "test_credits.sqlite3"
    database = Database(db_path)
    database.migrate()
    store = CreditsStore(database)
    return store, database


def test_initial_credits_grant_and_ledger(credits_env):
    store, _ = credits_env
    # User 1 is auto-granted 100 credits on first access
    c = store.get_or_create(1)
    assert c["balance"] == 100
    assert c["total_earned"] == 100
    assert c["total_spent"] == 0
    assert c["checked_in_today"] is False

    txs = store.list_transactions(1)
    assert len(txs) == 1
    assert txs[0]["amount"] == 100
    assert txs[0]["action_type"] == "initial_grant"
    assert txs[0]["balance_after"] == 100


def test_daily_checkin_and_no_repeat(credits_env):
    store, _ = credits_env
    ok, msg, c = store.checkin(1)
    assert ok is True
    assert "签到成功" in msg
    assert c["balance"] in (101, 102)  # 1 on weekday, 2 on weekend
    assert c["checked_in_today"] is True

    # Repeat checkin on same day should be rejected gracefully
    ok2, msg2, c2 = store.checkin(1)
    assert ok2 is False
    assert "今日已完成签到" in msg2
    assert c2["balance"] == c["balance"]


def test_estimate_cost_formula(credits_env):
    store, _ = credits_env
    # 35.5 minutes (2130 s) -> 36 minutes -> 36 * 1.6 = 57.6 -> 58
    e1 = store.estimate_cost(2130.0)
    assert e1["duration_minutes"] == 36
    assert e1["required_credits"] == 58

    # 60 minutes (3600 seconds) -> 60 * 1.6 = 96
    e2 = store.estimate_cost(3600.0)
    assert e2["duration_minutes"] == 60
    assert e2["required_credits"] == 96


def test_deduct_and_insufficient_error(credits_env):
    store, _ = credits_env
    # Deduct 56 credits from 100
    res = store.deduct(
        1, amount=56, action_type="transcribe_process", title="AI处理播客", reference_id="8977"
    )
    assert res["balance"] == 44
    assert res["total_spent"] == 56

    txs = store.list_transactions(1)
    assert txs[0]["amount"] == -56
    assert txs[0]["balance_after"] == 44

    # Deducting 50 more should fail because balance is 44
    with pytest.raises(InsufficientCreditsError) as exc_info:
        store.deduct(1, amount=50, action_type="transcribe_process", title="Another")
    assert exc_info.value.required == 50
    assert exc_info.value.available == 44


def test_refund_on_failure(credits_env):
    store, _ = credits_env
    store.deduct(
        1, amount=56, action_type="transcribe_process", title="AI处理播客", reference_id="8977"
    )
    refunded = store.refund(1, amount=56, title="AI处理失败退款", reference_id="8977")
    assert refunded["balance"] == 100
    assert refunded["total_spent"] == 0

    txs = store.list_transactions(1)
    assert txs[0]["amount"] == 56
    assert txs[0]["balance_after"] == 100
    assert "退款" in txs[0]["title"]


def test_api_endpoints(tmp_path):
    db_path = tmp_path / "app_credits.sqlite3"
    database = Database(db_path)
    database.migrate()

    # Insert a dummy episode for estimate API
    with database.transaction() as conn:
        conn.execute(
            """
            INSERT INTO podcasts (id, title, feed_url, resolved_at)
            VALUES (1, 'Test Podcast', 'https://example.com/feed.xml', '2026-10-27T00:00:00Z')
            """
        )
        conn.execute(
            """
            INSERT INTO episodes (id, podcast_id, episode_key, title, published_at,
                                  duration_seconds, enclosure_url, rss_item_hash,
                                  created_at, updated_at)
            VALUES (8977, 1, 'ep-8977', '科技早知道 S10E33', '2026-10-22T00:00:00Z', 2130.0,
                    'https://example.com/audio.mp3', 'hash1',
                    '2026-10-27T00:00:00Z', '2026-10-27T00:00:00Z')
            """
        )

    app = create_app(db_path, tmp_path)
    client = TestClient(app)

    # 1. GET /api/user/credits
    r = client.get("/api/user/credits")
    assert r.status_code == 200
    data = r.json()
    assert data["credits"]["balance"] == 100
    assert data["checked_in_today"] is False
    assert len(data["recent_transactions"]) == 1

    # 2. POST /api/user/credits/checkin
    r_checkin = client.post("/api/user/credits/checkin")
    assert r_checkin.status_code == 200
    c_data = r_checkin.json()
    assert c_data["success"] is True
    assert c_data["credits"]["balance"] in (101, 102)

    # 3. GET /api/episodes/8977/estimate-credits
    r_est = client.get("/api/episodes/8977/estimate-credits")
    assert r_est.status_code == 200
    est_data = r_est.json()
    assert est_data["episode_id"] == 8977
    assert est_data["duration_minutes"] == 36
    assert est_data["required_credits"] == 58
    assert est_data["sufficient"] is True
    assert est_data["shortage"] == 0


def test_process_episode_insufficient_credits_returns_402(tmp_path):
    db_path = tmp_path / "app_credits_402.sqlite3"
    database = Database(db_path)
    database.migrate()

    # Episode with 200 minutes requires ~320 credits
    with database.transaction() as conn:
        conn.execute(
            """
            INSERT INTO podcasts (id, title, feed_url, resolved_at)
            VALUES (1, 'Test Podcast', 'https://example.com/feed.xml', '2026-10-27T00:00:00Z')
            """
        )
        conn.execute(
            """
            INSERT INTO episodes (id, podcast_id, episode_key, title, published_at,
                                  duration_seconds, enclosure_url, rss_item_hash,
                                  created_at, updated_at)
            VALUES (9001, 1, 'ep-9001', '超长节目 3小时', '2026-10-22T00:00:00Z', 12000.0,
                    'https://example.com/long.mp3', 'hashlong',
                    '2026-10-27T00:00:00Z', '2026-10-27T00:00:00Z')
            """
        )

    app = create_app(db_path, tmp_path)
    client = TestClient(app)

    # Enable ASR profile for episode_processing
    client.post(
        "/api/asr/providers/1/credentials",
        json={"label": "Fix", "api_key": "fixture-key", "enabled": True},
    )
    client.put(
        "/api/asr/providers/1",
        json={
            "display_name": "ElevenLabs",
            "base_url": "https://api.elevenlabs.io",
            "selected_model": "scribe_v2",
            "enabled": True,
            "active_for_tasks": ["episode_processing"],
        },
    )

    # Initial balance is 100, but 12000s (200m) requires 320 credits
    res = client.post(
        "/api/episodes/9001/process",
        json={
            "mode": "draft",
            "include_ai": False,
            "provider_id": None,
            "asr_profile_id": 1,
            "confirm_asr": True,
            "confirmation_id": "test-insufficient-confirm",
        },
    )
    assert res.status_code == 402
    assert "积分不足" in res.json()["detail"]


def test_ask_question_deducts_credit_and_blocks_when_empty(tmp_path):
    db_path = tmp_path / "app_ask_credits.sqlite3"
    database = Database(db_path)
    database.migrate()

    app = create_app(db_path, tmp_path)
    client = TestClient(app)

    # User 1 starts with 100 credits
    # Calling /api/ask with question should deduct 2 credits (for library ask) or 1 (for episode)
    res = client.post("/api/ask", json={"question": "测试全局检索问答？"})
    assert res.status_code == 200
    user_credits = client.get("/api/user/credits").json()
    assert user_credits["credits"]["balance"] == 98
    assert user_credits["recent_transactions"][0]["action_type"] == "ask_question"
    assert user_credits["recent_transactions"][0]["amount"] == -2

    # Deduct remaining 98 credits so balance becomes 0
    store = CreditsStore(database)
    store.deduct(1, amount=98, action_type="transcribe_process", title="清空测试")

    # Now asking should return 402 Insufficient credits
    res_empty = client.post("/api/ask", json={"question": "余额为0时提问？"})
    assert res_empty.status_code == 402
    assert "积分不足" in res_empty.json()["detail"]
