"""Collect authorized Podwise results using the official CLI's GET contracts.

This research tool never processes an episode, requests a translation, or marks
it read. Original responses and derived files stay in the ignored local corpus.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import sys
import tempfile
import time
import tomllib
from collections.abc import Callable, Mapping
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx

API_BASE_URL = "https://app.podwise.ai/api"
UPSTREAM_COMMIT = "496ee3a1fefa96d87f9b36fb93c1f4119ef33dc4"
LOCAL_ROOT = Path(__file__).resolve().parents[2] / "benchmarks/prompts/local/podwise-open-api"
PODWISE_HOSTS = {"podwise.ai", "app.podwise.ai", "beta.podwise.ai"}
CATEGORY_FIELDS = {
    "summary": ("summary", "03-summary.md"),
    "takeaways": ("takeaways", "04-takeaways.md"),
    "outline": ("chapters", "05-outline.md"),
    "mindmap": ("mindmap", "02-mindmap.md"),
    "qa": ("qas", "06-qa.md"),
    "keywords": ("keywords", "07-keywords.md"),
    "highlights": ("highlights", "08-highlights.md"),
}
ARTIFACT_NAMES = {item[1] for item in CATEGORY_FIELDS.values()} | {
    "01-transcript.md",
    "01-transcript.json",
    "raw-summary.json",
    "raw-transcripts.json",
}


class CollectionError(ValueError):
    """Safe diagnostic that never includes credentials or server response text."""


class AuthenticationError(CollectionError):
    """Stop the batch when authorization or the account plan does not permit reading."""


def episode_id(value: str) -> int:
    if re.fullmatch(r"[0-9]+", value) and int(value) > 0:
        return int(value)
    parsed = urlsplit(value)
    if (
        parsed.scheme == "https"
        and parsed.netloc in PODWISE_HOSTS
        and (match := re.fullmatch(r"/dashboard/episodes/([0-9]+)/?", parsed.path))
        and int(match[1]) > 0
    ):
        return int(match[1])
    raise CollectionError("Use a positive episode ID or an official Podwise episode URL")


def _text(item: dict[str, Any], field: str) -> str:
    value = item.get(field, "")
    if value is None:
        return ""
    if not isinstance(value, str):
        raise CollectionError(f"Invalid text field: {field}")
    return value


def validate_response(payload: Any, seq: int, resource: str) -> None:
    if not isinstance(payload, dict) or payload.get("success") is not True:
        raise CollectionError(f"{resource}: API did not confirm success")
    episode = payload.get("episode")
    if not isinstance(episode, dict) or type(episode.get("seq")) is not int:
        raise CollectionError(f"{resource}: episode identity is missing")
    if episode["seq"] != seq:
        raise CollectionError(f"{resource}: episode identity does not match the request")
    result = payload.get("result")
    if resource == "transcripts":
        if not isinstance(result, list):
            raise CollectionError("transcripts: result must be an array")
        for item in result:
            if not isinstance(item, dict):
                raise CollectionError("transcripts: invalid segment")
            _text(item, "content")
            _text(item, "time")
            _text(item, "speaker")
        return
    if resource != "summary" or not isinstance(result, dict):
        raise CollectionError("summary: result must be an object")
    for field in ("summary", "mindmap"):
        if result.get(field) is not None:
            _text(result, field)
    for field, text_fields in (
        ("takeaways", ()),
        ("chapters", ("title", "summary", "time")),
        ("qas", ("question", "answer", "question_speaker", "answer_speaker")),
        ("keywords", ("key", "desc")),
        ("highlights", ("time", "content")),
    ):
        if result.get(field) is None:
            continue
        if not isinstance(result[field], list):
            raise CollectionError(f"summary: {field} must be an array")
        for item in result[field]:
            if field == "takeaways" and isinstance(item, str):
                continue
            if not text_fields or not isinstance(item, dict):
                raise CollectionError(f"summary: invalid {field} item")
            for key in text_fields:
                _text(item, key)


def _json_bytes(value: Any) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def _document(title: str, body: str) -> bytes:
    return f"# {title}\n\n{body.rstrip()}\n".encode()


def build_artifacts(
    summary_response: dict[str, Any], transcript_response: dict[str, Any], seq: int
) -> tuple[dict[str, bytes], dict[str, dict[str, Any]]]:
    """Format source text without paraphrasing, grouping segments, or inventing XMind."""
    validate_response(summary_response, seq, "summary")
    validate_response(transcript_response, seq, "transcripts")
    summary = summary_response["result"]
    segments = transcript_response["result"]
    files: dict[str, bytes] = {"01-transcript.json": _json_bytes(segments)}
    categories: dict[str, dict[str, Any]] = {}

    def add(category: str, present: bool, value: Any, filename: str, content: bytes) -> None:
        value = value.strip() if isinstance(value, str) else value
        status = "available" if value else "empty" if present else "missing"
        categories[category] = {"status": status, "file": filename if value else None}
        if value:
            files[filename] = content

    transcript = "\n\n".join(
        f"[{item.get('time', '')}]"
        + (f" **{item['speaker']}:**" if item.get("speaker") else "")
        + f"\n{item['content']}"
        for item in segments
        if item.get("content")
    )
    add("transcript", True, transcript, "01-transcript.md", _document("Transcript", transcript))
    for category, (field, filename) in CATEGORY_FIELDS.items():
        value = summary.get(field)
        if field in ("summary", "mindmap"):
            body = value or ""
        elif field == "takeaways":
            body = "\n".join(f"* {item}" for item in value or [])
        elif field == "chapters":
            body = "\n\n".join(
                f"## {item.get('title', '')}\n\n[{item.get('time', '')}]"
                + (" [ad]" if item.get("has_ads") is True else "")
                + f"\n\n{item.get('summary', '')}"
                for item in value or []
            )
        elif field == "qas":
            body = "\n\n---\n\n".join(
                f"**Q: {item.get('question', '')}**\n"
                + (
                    f"\nQuestion speaker: {item['question_speaker']}\n"
                    if item.get("question_speaker")
                    else ""
                )
                + f"\nA: {item.get('answer', '')}"
                + (
                    f"\n\nAnswer speaker: {item['answer_speaker']}"
                    if item.get("answer_speaker")
                    else ""
                )
                for item in value or []
            )
        elif field == "keywords":
            body = "\n\n".join(
                f"* **{item.get('key', '')}**: {item.get('desc', '')}" for item in value or []
            )
        else:
            body = "\n\n".join(
                f"* [{item.get('time', '')}] {item.get('content', '')}" for item in value or []
            )
        content = body.encode() if field == "mindmap" else _document(category.title(), body)
        add(category, field in summary, body, filename, content)
    return files, categories


def load_credentials(config_path: Path | None, environ: Mapping[str, str] = os.environ) -> str:
    """Read only an explicitly selected CLI config; environment wins as in upstream."""
    config: dict[str, Any] = {}
    if config_path is not None:
        try:
            config = tomllib.loads(config_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise CollectionError(
                "Cannot read the explicitly selected Podwise CLI config"
            ) from None
    api_url = environ.get("PODWISE_API_URL") or config.get("api_base_url", API_BASE_URL)
    if not isinstance(api_url, str) or api_url.rstrip("/") != API_BASE_URL:
        raise CollectionError("This collector only sends credentials to the official Podwise API")
    key = environ.get("PODWISE_API_KEY") or config.get("api_key", "")
    if not isinstance(key, str) or not key.strip():
        raise CollectionError(
            "Podwise authorization is missing. Set PODWISE_API_KEY locally, or complete "
            "podwise auth and explicitly select its config with --credential-config. "
            "Do not paste the key into chat."
        )
    key = key.strip()
    if any(character.isspace() for character in key) or not key.isascii():
        raise CollectionError("Podwise API credential has an invalid format")
    return key


def _retry_delay(response: httpx.Response, attempt: int) -> float:
    delay = float(2 ** (attempt - 1))
    header = response.headers.get("Retry-After")
    if header:
        try:
            delay = float(header)
        except ValueError:
            try:
                deadline = parsedate_to_datetime(header)
                delay = (deadline - datetime.now(UTC)).total_seconds()
            except (TypeError, ValueError, OverflowError):
                pass
    if not math.isfinite(delay) or delay > 60:
        raise CollectionError("Podwise requested a longer retry delay; resume the batch later")
    return max(0.0, delay)


def fetch_resource(
    client: httpx.Client,
    seq: int,
    resource: str,
    *,
    sleep: Callable[[float], None] = time.sleep,
) -> bytes:
    if resource not in ("summary", "transcripts"):
        raise CollectionError("Unsupported read resource")
    path = f"{API_BASE_URL}/open/v1/episodes/{seq}/{resource}"
    for attempt in range(1, 4):
        try:
            response = client.get(path, follow_redirects=False)
        except httpx.TransportError:
            if attempt == 3:
                raise CollectionError(
                    f"{resource}: network request failed after 3 attempts"
                ) from None
            sleep(float(2 ** (attempt - 1)))
            continue
        if response.status_code in (401, 402, 403):
            raise AuthenticationError(
                f"{resource}: authorization denied (HTTP {response.status_code})"
            )
        if attempt < 3 and (
            response.status_code in (408, 429) or 500 <= response.status_code < 600
        ):
            sleep(_retry_delay(response, attempt))
            continue
        if not 200 <= response.status_code < 300:
            raise CollectionError(f"{resource}: request failed (HTTP {response.status_code})")
        try:
            payload = response.json()
        except ValueError:
            raise CollectionError(f"{resource}: response is not valid JSON") from None
        validate_response(payload, seq, resource)
        return response.content
    raise CollectionError(f"{resource}: request did not complete")


def _write_immutable(path: Path, content: bytes) -> None:
    if path.is_symlink():
        raise CollectionError("Snapshot files must not be symbolic links")
    if path.exists():
        if path.read_bytes() != content:
            raise CollectionError("Existing snapshot differs; choose a new --batch")
        return
    fd, temporary = tempfile.mkstemp(prefix=".collect-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(content)
        try:
            os.link(temporary, path)
        except FileExistsError:
            if path.read_bytes() != content:
                raise CollectionError("Another collector wrote a different snapshot") from None
    finally:
        Path(temporary).unlink(missing_ok=True)


def _load_json(path: Path) -> Any:
    if path.is_symlink():
        raise CollectionError("Snapshot files must not be symbolic links")
    try:
        return json.loads(path.read_bytes())
    except (OSError, ValueError):
        raise CollectionError(
            "Saved snapshot is unreadable; preserve it and use a new --batch"
        ) from None


def batch_path(batch: str) -> Path:
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}", batch):
        raise CollectionError("Batch must be 1-80 ASCII letters, digits, hyphens or underscores")
    path = (LOCAL_ROOT / batch).resolve()
    if not path.is_relative_to(LOCAL_ROOT.resolve()):
        raise CollectionError("Batch path escapes the managed reference directory")
    return path


def collect_episode(client: httpx.Client, root: Path, seq: int) -> dict[str, Any]:
    folder = root / f"episode-{seq}"
    if folder.resolve().parent != root.resolve():
        raise CollectionError("Episode path escapes the selected batch")
    folder.mkdir(parents=True, exist_ok=True)
    metadata_path = folder / "metadata.json"
    if metadata_path.exists():
        metadata = _load_json(metadata_path)
        if (
            not isinstance(metadata, dict)
            or metadata.get("episode_id") != seq
            or not isinstance(metadata.get("files"), dict)
            or not {"raw-summary.json", "raw-transcripts.json"} <= metadata["files"].keys()
        ):
            raise CollectionError("Saved snapshot identity or file manifest is invalid")
        for name, fingerprint in metadata["files"].items():
            if (
                name not in ARTIFACT_NAMES
                or not (folder / name).is_file()
                or (folder / name).is_symlink()
            ):
                raise CollectionError("Saved snapshot contains missing or unexpected files")
            if hashlib.sha256((folder / name).read_bytes()).hexdigest() != fingerprint:
                raise CollectionError(
                    "Saved snapshot hash changed; preserve it and use a new --batch"
                )
        expected_files, categories = build_artifacts(
            _load_json(folder / "raw-summary.json"),
            _load_json(folder / "raw-transcripts.json"),
            seq,
        )
        expected_names = set(expected_files) | {"raw-summary.json", "raw-transcripts.json"}
        complete = all(item["status"] == "available" for item in categories.values())
        if (
            set(metadata["files"]) != expected_names
            or metadata.get("categories") != categories
            or metadata.get("content_complete") != complete
        ):
            raise CollectionError("Saved snapshot manifest does not match its source responses")
        return {
            "episode_id": seq,
            "state": "cached",
            "folder": str(folder),
            "content_complete": metadata.get("content_complete") is True,
        }

    resources: dict[str, Any] = {}
    for resource in ("summary", "transcripts"):
        raw_path = folder / f"raw-{resource}.json"
        if not raw_path.exists():
            _write_immutable(raw_path, fetch_resource(client, seq, resource))
        resources[resource] = _load_json(raw_path)
        validate_response(resources[resource], seq, resource)
    files, categories = build_artifacts(resources["summary"], resources["transcripts"], seq)
    for name, content in files.items():
        _write_immutable(folder / name, content)
    names = sorted(set(files) | {"raw-summary.json", "raw-transcripts.json"})
    metadata = {
        "schema_version": "podwise-open-api-reference-v1",
        "episode_id": seq,
        "episode": resources["summary"]["episode"],
        "url": f"https://app.podwise.ai/dashboard/episodes/{seq}",
        "collected_at": datetime.now(UTC).isoformat(),
        "source": {
            "kind": "official_open_api",
            "contract_repository": "https://github.com/hardhackerlabs/podwise-cli",
            "contract_commit": UPSTREAM_COMMIT,
            "methods": ["GET"],
            "resources": {
                resource: {
                    "url": f"{API_BASE_URL}/open/v1/episodes/{seq}/{resource}",
                    "saved_at": datetime.fromtimestamp(
                        (folder / f"raw-{resource}.json").stat().st_mtime, UTC
                    ).isoformat(),
                }
                for resource in resources
            },
        },
        "content_complete": all(item["status"] == "available" for item in categories.values()),
        "categories": categories,
        "files": {name: hashlib.sha256((folder / name).read_bytes()).hexdigest() for name in names},
        "limitations": [
            "API fields are observed results, not private generation prompts or model evidence.",
            "Mindmap is original API Markdown, not a native XMind download.",
            "No transcript regrouping, paraphrasing or inferred end timestamps.",
            "CLI-format Markdown is a derived view; raw responses remain authoritative.",
        ],
    }
    _write_immutable(metadata_path, _json_bytes(metadata))
    return {
        "episode_id": seq,
        "state": "collected",
        "folder": str(folder),
        "content_complete": metadata["content_complete"],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("episodes", nargs="+", help="Explicit episode IDs or official episode URLs")
    parser.add_argument(
        "--batch", required=True, help="Immutable snapshot label; use a new one to refresh"
    )
    parser.add_argument(
        "--credential-config", type=Path, help="Explicit official CLI credential file"
    )
    parser.add_argument(
        "--dry-run", action="store_true", help="Show GET plan without credentials or I/O"
    )
    args = parser.parse_args(argv)
    try:
        ids = list(dict.fromkeys(episode_id(value) for value in args.episodes))
        root = batch_path(args.batch)
        if args.dry_run:
            print(
                json.dumps(
                    {
                        "batch": str(root),
                        "episode_ids": ids,
                        "methods": ["GET"],
                        "resources": ["summary", "transcripts"],
                        "network_used": False,
                    },
                    indent=2,
                )
            )
            return 0
        key = load_credentials(args.credential_config)
        results = []
        with httpx.Client(
            headers={"Authorization": f"Bearer {key}", "Accept": "application/json"},
            timeout=httpx.Timeout(30.0),
            follow_redirects=False,
        ) as client:
            for seq in ids:
                try:
                    results.append(collect_episode(client, root, seq))
                except CollectionError as error:
                    results.append({"episode_id": seq, "state": "failed", "error": str(error)})
                    if isinstance(error, AuthenticationError):
                        break
        report = {
            "schema_version": "podwise-open-api-collection-run-v1",
            "episode_ids": ids,
            "results": results,
            "finished_at": datetime.now(UTC).isoformat(),
        }
        root.mkdir(parents=True, exist_ok=True)
        filename = f"collection-{datetime.now(UTC).strftime('%Y%m%dT%H%M%S%fZ')}.json"
        _write_immutable(root / filename, _json_bytes(report))
        print(json.dumps({"report": str(root / filename), **report}, ensure_ascii=False, indent=2))
        return (
            0
            if len(results) == len(ids) and all(item.get("content_complete") for item in results)
            else 1
        )
    except (CollectionError, OSError) as error:
        print(
            str(error) if isinstance(error, CollectionError) else "Local snapshot I/O failed",
            file=sys.stderr,
        )
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
