import asyncio
import json
import threading

from podcast_news_lab.ask.episode_context import transcript_citations
from podcast_news_lab.ask.streaming import answer_events


def test_source_windows_keep_every_clause_and_speaker_boundary():
    rows = [
        {
            "id": str(i),
            "speaker": "A" if i < 3 else "B",
            "start_seconds": i * 10,
            "end_seconds": (i + 1) * 10,
            "text": text,
        }
        for i, text in enumerate(["第一个话题，", "仍然在解释原因，", "这是结论。", "最后一句。"])
    ]
    result = transcript_citations(
        {
            "episode": {"id": 3, "title": "本期", "podcast_title": "播客"},
            "sentences": rows,
            "source_layer": "raw",
        }
    )
    assert [item["sentence_ids"] for item in result] == [["0", "1", "2"], ["3"]]
    assert result[-1]["start_seconds"] == 30
    assert all(item["source_layer"] == "raw" for item in result)
    assert "".join(item["text"].replace(" ", "") for item in result) == "".join(
        row["text"] for row in rows
    )


def test_http_bridge_yields_before_provider_finishes_and_stops_on_cancel():
    proceed = threading.Event()
    stopped = threading.Event()

    def run(emit):
        emit({"type": "delta", "text": "第一段"})
        proceed.wait(timeout=2)
        try:
            emit({"type": "delta", "text": "第二段"})
        except InterruptedError:
            stopped.set()
            raise
        return {}

    async def check():
        stream = answer_events(run)
        first = await anext(stream)
        assert json.loads(first[6:])["text"] == "第一段"
        await stream.aclose()
        proceed.set()
        assert await asyncio.to_thread(stopped.wait, 2)

    asyncio.run(check())
