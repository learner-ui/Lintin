import hashlib
import json
import subprocess
import tarfile

import pytest

from scripts.deployment.package_web import package_web


def test_package_includes_shared_packages_and_current_edits_without_credentials(tmp_path):
    repo = tmp_path / "repo"
    repo.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    for name, content in {
        "web/app/page.tsx": "original UI",
        "packages/podcast-domain/src/time-label.ts": "shared domain",
        "scripts/import_local_episode.py": "upload import job",
        "config/editorial-topics.json": "{}",
        "config/mcporter.json": "local browser tooling",
        "scripts/unrelated_experiment.py": "local-only tool",
        "web/.env.local": "synthetic-private-value",
        "web/config.toml": "protected configuration",
        "web/private.key": "synthetic-private-key",
        "data/personal.sqlite3": "personal data",
    }.items():
        path = repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
    subprocess.run(["git", "add", "."], cwd=repo, check=True)
    subprocess.run(
        [
            "git",
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "-qm",
            "fixture",
        ],
        cwd=repo,
        check=True,
    )
    (repo / "web/app/page.tsx").write_text("current UI")
    result = package_web(repo, tmp_path / "package")
    with tarfile.open(result["archive"]) as archive:
        names = archive.getnames()
        assert "packages/podcast-domain/src/time-label.ts" in names
        assert "scripts/import_local_episode.py" in names
        assert "config/editorial-topics.json" in names
        assert "config/mcporter.json" not in names
        assert "scripts/unrelated_experiment.py" not in names
        assert archive.extractfile("web/app/page.tsx").read() == b"current UI"
        assert not any(
            ".env" in name or name.endswith((".key", ".sqlite3", "config.toml")) for name in names
        )
        manifest = json.load(archive.extractfile("deployment-manifest.json"))
        for item in manifest["files"]:
            assert (
                hashlib.sha256(archive.extractfile(item["path"]).read()).hexdigest()
                == item["sha256"]
            )


def test_package_refuses_source_symlinks_outside_the_checkout(tmp_path):
    repo = tmp_path / "repo"
    (repo / "web").mkdir(parents=True)
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    outside = tmp_path / "private.txt"
    outside.write_text("private fixture")
    (repo / "web/leak.ts").symlink_to(outside)
    with pytest.raises(ValueError):
        package_web(repo, tmp_path / "package")
    assert not (tmp_path / "package").exists()
