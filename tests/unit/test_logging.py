from __future__ import annotations

import json
import logging

from podcast_news_lab.logging import JsonlHandler


def test_jsonl_handler_reopens_after_external_logging_reconfiguration(tmp_path) -> None:
    log_path = tmp_path / "logs" / "run.jsonl"
    handler = JsonlHandler(log_path)
    logger = logging.getLogger("podcast_news_lab.test.closed_handler")
    logger.handlers = [handler]
    logger.propagate = False
    logger.setLevel(logging.INFO)

    logger.info("before reconfiguration")
    handler.close()
    logger.warning("after reconfiguration")
    handler.close()

    records = [json.loads(line) for line in log_path.read_text(encoding="utf-8").splitlines()]
    assert [record["message"] for record in records] == [
        "before reconfiguration",
        "after reconfiguration",
    ]
    assert records[1]["level"] == "WARNING"
