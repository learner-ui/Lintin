"""Build-time export of registry defaults, never provider settings or user data."""

from __future__ import annotations

import argparse
import ast
import hashlib
import json
import re
import sys
from dataclasses import asdict
from pathlib import Path
from string import Formatter

from podcast_news_lab.prompts.contracts import PromptDefinition
from podcast_news_lab.prompts.registry import _DEFAULT_VERSIONS, get_prompt

ROOT = Path(__file__).resolve().parents[1]
CONTRACTS = ROOT / "contracts/mobile/prompts"
NATIVE = ROOT / "apps/mobile/native/Sources/LintinCore/Resources/Prompts"
PARITY = ROOT / "apps/mobile/native/Tests/LintinCoreTests/Resources/PromptParity.json"


def json_bytes(value: object) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode()


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def required_fields(definition: PromptDefinition) -> list[str]:
    return sorted(
        {
            field
            for template in (definition.system_template, definition.user_template)
            for _, field, _, _ in Formatter().parse(template)
            if field and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", field)
        }
    )


def template_parts(template: str, fields: list[str]) -> list[dict[str, str]]:
    """Preserve all literal braces; replacement values are data, not templates."""
    parts = []
    cursor = 0
    for match in re.finditer(r"\{([A-Za-z_][A-Za-z0-9_]*)\}", template):
        if match[1] not in fields:
            continue
        if match.start() > cursor:
            parts.append({"literal": template[cursor : match.start()]})
        parts.append({"field": match[1]})
        cursor = match.end()
    if cursor < len(template):
        parts.append({"literal": template[cursor:]})
    return parts


def definition_owner(definition: PromptDefinition) -> str:
    owners = set()
    for name, module in tuple(sys.modules.items()):
        if not name.startswith("podcast_news_lab.prompts.") or not module:
            continue
        path = Path(module.__file__)
        names = {key for key, value in vars(module).items() if value is definition}
        if not names:
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        assigned = {
            target.id
            for node in tree.body
            if isinstance(node, (ast.Assign, ast.AnnAssign))
            for target in (node.targets if isinstance(node, ast.Assign) else [node.target])
            if isinstance(target, ast.Name)
        }
        if names & assigned:
            owners.add(path.resolve().relative_to(ROOT).as_posix())
    if len(owners) != 1:
        raise ValueError(f"Ambiguous prompt owner: {definition.prompt_id}: {sorted(owners)}")
    return owners.pop()


def build_export() -> dict[str, bytes]:
    files = {}
    entries = []
    for prompt_id in sorted(_DEFAULT_VERSIONS):
        definition = get_prompt(prompt_id)
        fields = required_fields(definition)
        payload = {
            **asdict(definition),
            "required_fields": fields,
            "system_parts": template_parts(definition.system_template, fields),
            "user_parts": template_parts(definition.user_template, fields),
        }
        relative = f"{prompt_id}/prompt.json"
        files[relative] = json_bytes(payload)
        owner = definition_owner(definition)
        entries.append(
            {
                "prompt_id": prompt_id,
                "version": definition.version,
                "path": relative,
                "sha256": sha256(files[relative]),
                "owner": owner,
                "owner_sha256": sha256((ROOT / owner).read_bytes()),
            }
        )
    registry = "src/podcast_news_lab/prompts/registry.py"
    renderer = "src/podcast_news_lab/prompts/contracts.py"
    files["manifest.json"] = json_bytes(
        {
            "format_version": 1,
            "selection": "registry_defaults_only",
            "registry": registry,
            "registry_sha256": sha256((ROOT / registry).read_bytes()),
            "renderer_contract": renderer,
            "renderer_contract_sha256": sha256((ROOT / renderer).read_bytes()),
            "prompts": entries,
        }
    )
    return files


def build_parity() -> bytes:
    """Synthetic protocol vectors, not model outputs or private source content."""
    cases = []
    for prompt_id in sorted(_DEFAULT_VERSIONS):
        definition = get_prompt(prompt_id)
        for label, content in (
            ("empty", ""),
            ("unicode", '离线 fixture 👂 é "quote"\n{{json}} \\'),
        ):
            values = {field: content for field in required_fields(definition)}
            rendered = definition.render(**values)
            cases.append({"case": label, "values": values, **asdict(rendered)})
    return json_bytes(cases)


def synchronize_file(path: Path, data: bytes, *, check: bool) -> bool:
    if path.exists() and path.read_bytes() == data:
        return True
    if check:
        print(f"DRIFT: {path}")
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return True


def synchronize(root: Path, files: dict[str, bytes], *, check: bool) -> bool:
    expected = set(files)
    existing = {path.relative_to(root).as_posix() for path in root.rglob("*.json")}
    stale = existing - expected
    if stale:
        raise ValueError(f"Unexpected generated files; review without deleting: {sorted(stale)}")
    results = [synchronize_file(root / name, data, check=check) for name, data in files.items()]
    return all(results)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Compare without writing")
    args = parser.parse_args()
    files = build_export()
    results = [synchronize(root, files, check=args.check) for root in (CONTRACTS, NATIVE)]
    results.append(synchronize_file(PARITY, build_parity(), check=args.check))
    print(f"{len(files) - 1} production-default templates; no provider/config/database access")
    return 0 if all(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
