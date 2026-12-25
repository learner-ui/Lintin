#!/usr/bin/env python3
"""Report architecture hotspots and reject unbudgeted growth.

The budgets are review triggers, not a claim that file length alone measures
quality. Existing exceptions are explicit and shrink as domains are extracted.
"""

from __future__ import annotations

import argparse
import ast
import re
import subprocess
import sys
import tomllib
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

SOURCE_SUFFIXES = {".py", ".ts", ".tsx", ".css", ".mjs"}
ROUTE_METHODS = {"get", "post", "put", "patch", "delete", "options", "head"}
FRONTEND_ROOTS = ("web/app/", "web/components/", "web/lib/")
FORBIDDEN_FRONTEND_TERMS = {
    "sqlite3": "SQLite",
    "keychain": "Keychain",
    "openai": "provider SDK",
    "assemblyai": "provider SDK",
    "elevenlabs": "provider SDK",
}
CSS_IMPORT = re.compile(r'@import\s+["\']([^"\']+)["\']\s*;')
CSS_SIDE_EFFECT_IMPORT = re.compile(r'\bimport\s*["\']([^"\']+\.css)["\']\s*;')


@dataclass(frozen=True)
class FileMetric:
    path: str
    category: str
    lines: int
    bytes: int
    state_hooks: int = 0
    effect_hooks: int = 0
    ref_hooks: int = 0


def _tracked_files(root: Path) -> list[str]:
    completed = subprocess.run(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        cwd=root,
        check=True,
        capture_output=True,
    )
    return sorted(item.decode() for item in completed.stdout.split(b"\0") if item)


def _category(path: str) -> str:
    suffix = Path(path).suffix
    if path.startswith("tests/") or "/tests/" in path or path.endswith(".test.mjs"):
        return "Test"
    if path.startswith("scripts/") or path.startswith("experiments/"):
        return "Script"
    return {
        ".py": "Python",
        ".ts": "TS",
        ".tsx": "TSX",
        ".css": "CSS",
        ".mjs": "Script",
    }.get(suffix, "Other")


def _metric(root: Path, path: str) -> FileMetric:
    payload = (root / path).read_bytes()
    text = payload.decode("utf-8", errors="replace")
    return FileMetric(
        path=path,
        category=_category(path),
        lines=len(text.splitlines()),
        bytes=len(payload),
        state_hooks=len(re.findall(r"\buseState\s*\(", text)),
        effect_hooks=len(re.findall(r"\buseEffect\s*\(", text)),
        ref_hooks=len(re.findall(r"\buseRef\s*\(", text)),
    )


def _route_count(path: Path) -> int:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    count = 0
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for decorator in node.decorator_list:
            call = decorator if isinstance(decorator, ast.Call) else None
            target = call.func if call is not None else decorator
            if isinstance(target, ast.Attribute) and target.attr in ROUTE_METHODS:
                count += 1
    return count


def _local_import_hotspots(root: Path, paths: list[str]) -> list[tuple[str, int]]:
    counts: Counter[str] = Counter()
    for path in paths:
        if not path.startswith("src/podcast_news_lab/") or not path.endswith(".py"):
            continue
        try:
            tree = ast.parse((root / path).read_text(encoding="utf-8"), filename=path)
        except SyntaxError:
            continue
        seen: set[str] = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.module:
                module = node.module
            elif isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name.startswith("podcast_news_lab"):
                        seen.add(alias.name)
                continue
            else:
                continue
            if module.startswith("podcast_news_lab"):
                seen.add(module)
        counts.update(seen)
    return counts.most_common(12)


def _css_inventory(
    root: Path, paths: list[str]
) -> tuple[list[tuple[str, int]], list[tuple[str, list[str]]]]:
    selector_files: dict[str, set[str]] = defaultdict(set)
    counts: list[tuple[str, int]] = []
    for path in paths:
        if not path.endswith(".css"):
            continue
        text = re.sub(r"/\*.*?\*/", "", (root / path).read_text(encoding="utf-8"), flags=re.S)
        selectors: set[str] = set()
        for match in re.finditer(r"([^{}]+)\{", text):
            group = match.group(1).strip()
            if not group or group.startswith("@"):
                continue
            for raw in group.split(","):
                selector = re.sub(r"\s+", " ", raw.strip())
                if selector and not selector.startswith(("from", "to", "0%", "100%")):
                    selectors.add(selector)
                    selector_files[selector].add(path)
        counts.append((path, len(selectors)))
    duplicates = [
        (selector, sorted(files)) for selector, files in selector_files.items() if len(files) > 1
    ]
    duplicates.sort(key=lambda item: (-len(item[1]), item[0]))
    return sorted(counts, key=lambda item: (-item[1], item[0])), duplicates


def _router_boundary_errors(root: Path, paths: list[str]) -> list[str]:
    errors: list[str] = []
    for path in paths:
        if not path.startswith("src/podcast_news_lab/") or not path.endswith(".py"):
            continue
        text = (root / path).read_text(encoding="utf-8")
        if "APIRouter" not in text:
            continue
        if re.search(r"\bsqlite3\s*\.\s*connect\s*\(", text):
            errors.append(f"{path}: Router must use a Store/Database, not sqlite3.connect")
        tree = ast.parse(text, filename=path)
        if any(
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "execute"
            for node in ast.walk(tree)
        ):
            errors.append(f"{path}: Router must not execute SQL directly; inject a Service/Store")
        if re.search(r"\bsubprocess\s*\.", text):
            errors.append(f"{path}: Router must not execute subprocesses")
    return errors


def _frontend_boundary_errors(
    root: Path, paths: list[str], external_fetches: list[dict[str, object]] | None = None
) -> list[str]:
    """``external_fetches`` are recorded exceptions to same-origin fetches (path + URL prefix)."""
    allowed = [(str(item["path"]), str(item["target_prefix"])) for item in external_fetches or []]
    errors: list[str] = []
    for path in paths:
        if not path.startswith(FRONTEND_ROOTS) or Path(path).suffix not in {".ts", ".tsx"}:
            continue
        text = (root / path).read_text(encoding="utf-8")
        module_specifiers = {
            match.group(1).lower()
            for match in re.finditer(
                r"(?:\bfrom\s+|\bimport\s*\(|\brequire\s*\()\s*[\"']([^\"']+)[\"']",
                text,
            )
        }
        module_specifiers.update(
            match.group(1).lower() for match in re.finditer(r"\bimport\s*[\"']([^\"']+)[\"']", text)
        )
        for term, label in FORBIDDEN_FRONTEND_TERMS.items():
            if any(term in specifier for specifier in module_specifiers):
                errors.append(f"{path}: frontend must not import {label} dependencies")
        for match in re.finditer(r"\bfetch\s*\(\s*([\"'`])([^\"'`]+)\1", text):
            target = match.group(2)
            if target.startswith(("/api/", "${", "/")):
                continue
            if any(path == owner and target.startswith(prefix) for owner, prefix in allowed):
                continue
            errors.append(f"{path}: literal fetch target must use same-origin /api/* ({target})")
    return errors


def _css_manifest_errors(root: Path, manifests: list[dict[str, object]]) -> list[str]:
    errors: list[str] = []
    for manifest in manifests:
        relative_path = str(manifest["path"])
        path = root / relative_path
        if not path.is_file():
            errors.append(f"{relative_path}: configured CSS manifest is missing")
            continue
        text = re.sub(r"/\*.*?\*/", "", path.read_text(encoding="utf-8"), flags=re.S)
        if "!important" in text:
            errors.append(f"{relative_path}: CSS manifest must not contain !important")
        imports = CSS_IMPORT.findall(text)
        remainder = CSS_IMPORT.sub("", text).strip()
        if remainder:
            errors.append(f"{relative_path}: CSS manifest may contain only @import rules")
        expected = [str(item) for item in manifest.get("imports", [])]
        if imports != expected:
            errors.append(
                f"{relative_path}: CSS manifest import order changed "
                f"(expected {expected}, found {imports})"
            )
    return errors


def _css_importers(root: Path, paths: list[str]) -> dict[str, set[str]]:
    importers: dict[str, set[str]] = defaultdict(set)
    root_resolved = root.resolve()
    for importer in paths:
        if Path(importer).suffix not in {".ts", ".tsx"}:
            continue
        text = (root / importer).read_text(encoding="utf-8")
        for specifier in CSS_SIDE_EFFECT_IMPORT.findall(text):
            if not specifier.startswith("."):
                continue
            resolved = ((root / importer).parent / specifier).resolve()
            try:
                stylesheet = resolved.relative_to(root_resolved).as_posix()
            except ValueError:
                continue
            importers[stylesheet].add(importer)
    return importers


def _css_route_owner_errors(
    root: Path,
    paths: list[str],
    owners: list[dict[str, object]],
) -> list[str]:
    errors: list[str] = []
    importers = _css_importers(root, paths)

    for ownership in owners:
        stylesheet = str(ownership["stylesheet"])
        owner = str(ownership["owner"])
        if not (root / stylesheet).is_file():
            errors.append(f"{stylesheet}: configured route-owned stylesheet is missing")
            continue
        if not (root / owner).is_file():
            errors.append(f"{stylesheet}: configured CSS route owner is missing ({owner})")
            continue
        actual = sorted(importers.get(stylesheet, set()))
        runtime_loaders = [str(item) for item in ownership.get("runtime_loaders", [])]
        expected = sorted([owner, *runtime_loaders])
        if len(expected) != len(set(expected)):
            errors.append(f"{stylesheet}: duplicate route CSS runtime loader")
        if actual != expected:
            errors.append(
                f"{stylesheet}: route-owned CSS must be imported only by {expected} "
                f"(found {actual})"
            )
    return errors


def _css_shared_owner_errors(
    root: Path,
    paths: list[str],
    owners: list[dict[str, object]],
) -> list[str]:
    errors: list[str] = []
    importers = _css_importers(root, paths)
    for ownership in owners:
        stylesheet = str(ownership["stylesheet"])
        owner = str(ownership["owner"])
        if not (root / stylesheet).is_file():
            errors.append(f"{stylesheet}: configured shared stylesheet is missing")
            continue
        if not (root / owner).is_file():
            errors.append(f"{stylesheet}: configured shared CSS loader is missing ({owner})")
            continue
        stylesheet_text = (root / stylesheet).read_text(encoding="utf-8")
        actual = sorted(importers.get(stylesheet, set()))
        # Independent runtimes may load the same source stylesheet. Each loader
        # is registered per file; this never permits extra route-level imports.
        runtime_loaders = [str(item) for item in ownership.get("runtime_loaders", [])]
        expected = sorted([owner, *runtime_loaders])
        if len(expected) != len(set(expected)):
            errors.append(f"{stylesheet}: duplicate shared CSS runtime loader")
        if actual != expected:
            errors.append(
                f"{stylesheet}: shared CSS must be imported only by {expected} (found {actual})"
            )

        consumers = ownership.get("consumers", [])
        if len(consumers) < 2:
            errors.append(f"{stylesheet}: shared CSS must declare at least two consumers")
        for consumer in consumers:
            if not isinstance(consumer, dict):
                errors.append(f"{stylesheet}: CSS consumers must declare path and marker")
                continue
            consumer_path = str(consumer.get("path", ""))
            marker = str(consumer.get("marker", ""))
            source_marker = str(consumer.get("source_marker", marker))
            css_marker = str(consumer.get("css_marker", marker))
            path = root / consumer_path
            if not consumer_path or not path.is_file():
                errors.append(f"{stylesheet}: configured CSS consumer is missing ({consumer_path})")
                continue
            if not source_marker or not css_marker:
                errors.append(
                    f"{stylesheet}: CSS consumer must declare source and CSS markers "
                    f"({consumer_path})"
                )
                continue
            if source_marker not in path.read_text(encoding="utf-8"):
                errors.append(
                    f"{stylesheet}: CSS consumer marker is missing "
                    f"({consumer_path}: {source_marker})"
                )
            marker_selector = re.compile(rf"\.{re.escape(css_marker)}(?![\w-])")
            if not marker_selector.search(stylesheet_text):
                errors.append(
                    f"{stylesheet}: configured consumer marker is not a CSS selector ({css_marker})"
                )

        contract_tests = [str(item) for item in ownership.get("contract_tests", [])]
        if not contract_tests:
            errors.append(f"{stylesheet}: shared CSS must declare a rendered contract test")
        stylesheet_name = Path(stylesheet).name
        stylesheet_reference = re.compile(rf"(?<![\w-]){re.escape(stylesheet_name)}(?![\w-])")
        for contract_test in contract_tests:
            contract_path = root / contract_test
            if not contract_path.is_file():
                errors.append(
                    f"{stylesheet}: configured CSS contract test is missing ({contract_test})"
                )
                continue
            contract_text = contract_path.read_text(encoding="utf-8")
            if not stylesheet_reference.search(contract_text):
                errors.append(
                    f"{stylesheet}: CSS contract test must reference the stylesheet "
                    f"({contract_test})"
                )
    return errors


def run(root: Path, config_path: Path, *, top: int) -> int:
    config = tomllib.loads(config_path.read_text(encoding="utf-8"))
    thresholds: dict[str, int] = config["thresholds"]
    legacy = {item["path"]: item for item in config.get("legacy", [])}
    generated = {item["path"]: item for item in config.get("generated", [])}
    tracked = _tracked_files(root)
    source_paths = [
        path for path in tracked if Path(path).suffix in SOURCE_SUFFIXES and (root / path).is_file()
    ]
    metrics = [_metric(root, path) for path in source_paths]
    warnings: list[str] = []
    errors: list[str] = []

    for item in metrics:
        if item.path in generated:
            continue
        budget = legacy.get(item.path)
        if budget:
            if item.lines > budget["max_lines"] or item.bytes > budget["max_bytes"]:
                errors.append(
                    f"{item.path}: legacy budget grew to {item.lines} lines/{item.bytes} bytes "
                    f"(limit {budget['max_lines']}/{budget['max_bytes']})"
                )
        elif (
            item.category in {"Python", "TS", "TSX"}
            and item.lines > thresholds["source_fail_lines"]
        ):
            errors.append(f"{item.path}: unbudgeted source file has {item.lines} lines")
        elif item.category == "Test" and (
            item.lines > thresholds["test_fail_lines"] or item.bytes > thresholds["test_fail_bytes"]
        ):
            errors.append(
                f"{item.path}: unbudgeted test file has {item.lines} lines/{item.bytes} bytes "
                f"(limit {thresholds['test_fail_lines']}/{thresholds['test_fail_bytes']})"
            )

        if (
            item.category in {"Python", "TS", "TSX"}
            and item.lines > thresholds["source_warn_lines"]
        ):
            warnings.append(f"{item.path}: source review trigger ({item.lines} lines)")
        if item.category == "TSX" and item.lines > thresholds["react_warn_lines"]:
            hooks = item.state_hooks + item.effect_hooks + item.ref_hooks
            warnings.append(
                f"{item.path}: React review trigger "
                f"({item.lines} lines, {hooks} state/effect/ref hooks)"
            )
        if item.category == "Test" and (
            item.lines > thresholds["test_warn_lines"] or item.bytes > thresholds["test_warn_bytes"]
        ):
            warnings.append(
                f"{item.path}: test split trigger ({item.lines} lines/{item.bytes} bytes)"
            )
        if item.category == "Script" and item.lines > thresholds["script_warn_lines"]:
            warnings.append(f"{item.path}: script review trigger ({item.lines} lines)")
        if item.category == "CSS" and item.bytes > thresholds["css_warn_bytes"]:
            warnings.append(f"{item.path}: CSS ownership review trigger ({item.bytes} bytes)")
        if (
            item.path.startswith("src/podcast_news_lab/")
            and item.path.endswith(("api.py", "_api.py"))
            and item.lines > thresholds["router_warn_lines"]
        ):
            warnings.append(f"{item.path}: Router review trigger ({item.lines} lines)")

    for budget in config.get("route_budgets", []):
        count = _route_count(root / budget["path"])
        if count > budget["max_routes"]:
            errors.append(
                f"{budget['path']}: route count grew to {count} (limit {budget['max_routes']})"
            )
        print(f"Route budget: {budget['path']} = {count}/{budget['max_routes']}")

    errors.extend(_router_boundary_errors(root, source_paths))
    errors.extend(
        _frontend_boundary_errors(root, source_paths, config.get("external_fetch", []))
    )
    errors.extend(_css_manifest_errors(root, config.get("css_manifests", [])))
    errors.extend(_css_route_owner_errors(root, source_paths, config.get("css_route_owners", [])))
    errors.extend(_css_shared_owner_errors(root, source_paths, config.get("css_shared_owners", [])))

    grouped: dict[str, list[FileMetric]] = defaultdict(list)
    for item in metrics:
        grouped[item.category].append(item)
    for category in ("Python", "TS", "TSX", "CSS", "Test", "Script"):
        print(f"\n{category} top files")
        for item in sorted(grouped[category], key=lambda metric: (-metric.bytes, metric.path))[
            :top
        ]:
            marker = (
                " GENERATED" if item.path in generated else " LEGACY" if item.path in legacy else ""
            )
            print(f"  {item.lines:5} lines {item.bytes:8} bytes{marker:7} {item.path}")

    print("\nLocal import hotspots")
    for module, count in _local_import_hotspots(root, source_paths):
        print(f"  {count:3} importers  {module}")

    css_counts, css_duplicates = _css_inventory(root, source_paths)
    print("\nCSS selector inventory")
    for path, count in css_counts[:top]:
        print(f"  {count:5} selectors  {path}")
    print(f"  {len(css_duplicates)} selectors currently occur in multiple CSS files")
    global_duplicates = sum(
        sum(not f.endswith(".module.css") for f in files) > 1 for _, files in css_duplicates
    )
    module_reuse = len(css_duplicates) - global_duplicates
    print(f"  Global duplicates: {global_duplicates}, module-only reuses: {module_reuse}")
    if module_reuse > thresholds["css_module_reuse"]:
        errors.append(f"CSS module name reuse grew to {module_reuse}. Review component ownership.")
    if global_duplicates > thresholds["css_duplicate_selectors"]:
        errors.append(
            "CSS selector duplication grew to "
            f"{global_duplicates} (limit {thresholds['css_duplicate_selectors']}): "
            "reuse a shared owner or record a budget change with a reason"
        )
    for selector, files in css_duplicates[: min(top, 10)]:
        print(f"    {selector} -> {', '.join(files)}")

    if warnings:
        print("\nArchitecture warnings")
        for warning in sorted(set(warnings)):
            print(f"  WARN {warning}")
    if errors:
        print("\nArchitecture errors", file=sys.stderr)
        for error in sorted(set(errors)):
            print(f"  ERROR {error}", file=sys.stderr)
    print(f"\nArchitecture guard: {len(errors)} error(s), {len(set(warnings))} warning(s)")
    return 1 if errors else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--top", type=int, default=10, help="top files/selectors per report")
    parser.add_argument(
        "--config",
        type=Path,
        default=Path("config/architecture-budget.toml"),
    )
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    config_path = args.config if args.config.is_absolute() else root / args.config
    return run(root, config_path, top=args.top)


if __name__ == "__main__":
    raise SystemExit(main())
