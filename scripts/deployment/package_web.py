"""Package the current Web/Python source, including shared workspace packages."""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import tarfile
from pathlib import Path

SOURCE_DIRS = (
    "src/",
    "migrations/",
    "packages/",
    "web/",
    "scripts/deployment/",
    "deploy/",
    "tests/",
    "contracts/",
    "experiments/ui-reference-lab/scripts/",
    "docs/deployment/",
)
# Jobs launched by the API run these scripts from the release root.
SOURCE_FILES = {
    "README.md",
    "pyproject.toml",
    "uv.lock",
    "scripts/import_local_episode.py",
    # Developer-curated collection briefs read by the server discovery worker (ADR 0002).
    "config/editorial-topics.json",
}


def package_web(project: Path, target: Path) -> dict:
    project = project.resolve()
    files = set()
    for args in (["ls-files", "-z"], ["ls-files", "--others", "--exclude-standard", "-z"]):
        files.update(subprocess.check_output(["git", *args], cwd=project, text=True).split("\0"))
    selected = []
    for name in sorted(files):
        if not name or not (name.startswith(SOURCE_DIRS) or name in SOURCE_FILES):
            continue
        path = Path(name)
        if any(
            part.startswith(".env")
            or part in {"config.toml", ".understand-anything", "node_modules", ".next"}
            for part in path.parts
        ) or path.suffix in {".key", ".pem", ".sqlite3"}:
            continue
        source = project / path
        if not source.resolve().is_relative_to(project):
            raise ValueError("Deployment source escapes the checkout")
        if source.is_file():
            selected.append(
                {"path": name, "sha256": hashlib.sha256(source.read_bytes()).hexdigest()}
            )
    target.mkdir(mode=0o700, parents=True, exist_ok=False)
    manifest = {
        "base_commit": subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=project, text=True
        ).strip(),
        "mode": "full",
        "public_read_only": False,
        "files": selected,
    }
    manifest_path = target / "deployment-manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2))
    archive_path = target / "source.tar.gz"
    with tarfile.open(archive_path, "w:gz") as archive:
        for item in selected:
            archive.add(project / item["path"], arcname=item["path"], recursive=False)
        archive.add(manifest_path, arcname="deployment-manifest.json")
    archive_path.chmod(0o600)
    manifest_path.chmod(0o600)
    return {
        "archive": str(archive_path),
        "files": len(selected),
        "sha256": hashlib.sha256(archive_path.read_bytes()).hexdigest(),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", type=Path, required=True, help="New private output directory")
    args = parser.parse_args()
    print(json.dumps(package_web(Path(__file__).resolve().parents[2], args.target)))


if __name__ == "__main__":
    main()
