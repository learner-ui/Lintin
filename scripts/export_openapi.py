#!/usr/bin/env python3
"""Export or verify the deterministic FastAPI OpenAPI contract using temp data."""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from pathlib import Path
from typing import Any

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.web_api import create_app


def build_openapi() -> dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="pnlab-openapi-") as temporary:
        root = Path(temporary)
        app = create_app(
            database_path=root / "contract.sqlite3",
            data_root=root / "data",
            secret_store=MemorySecretStore(),
            asr_secret_store=MemorySecretStore(),
            ask_retrieval_mode="legacy",
        )
        return app.openapi()


def render_openapi() -> str:
    return json.dumps(build_openapi(), ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="fail when the snapshot is stale")
    parser.add_argument(
        "--output",
        type=Path,
        default=Path("contracts/openapi.json"),
    )
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    output = args.output if args.output.is_absolute() else root / args.output
    rendered = render_openapi()
    if args.check:
        if not output.exists() or output.read_text(encoding="utf-8") != rendered:
            print(f"OpenAPI snapshot is stale: {output.relative_to(root)}", file=sys.stderr)
            print("Run: uv run python scripts/export_openapi.py", file=sys.stderr)
            return 1
        print(f"OpenAPI snapshot is current: {output.relative_to(root)}")
        return 0
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(rendered, encoding="utf-8")
    print(f"Wrote {output.relative_to(root)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
