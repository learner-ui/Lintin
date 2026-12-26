import hashlib
import plistlib
import struct
import zipfile
from pathlib import Path

import pytest

from scripts.verify_release import APP, verify_artifacts


@pytest.fixture
def ipa(tmp_path: Path) -> Path:
    package = tmp_path / "Lintin-2026122601-official-unsigned.ipa"
    info = {
        "CFBundleIdentifier": "app.wind4557.anteater5891",
        "CFBundleSupportedPlatforms": ["iPhoneOS"],
        "CFBundleExecutable": "App",
        "CFBundleVersion": "2026122601",
    }
    with zipfile.ZipFile(package, "w") as archive:
        archive.writestr(APP + "Info.plist", plistlib.dumps(info))
        archive.writestr(APP + "App", struct.pack("<8I", 0xFEEDFACF, 0x0100000C, 0, 2, 0, 0, 0, 0))
        archive.writestr(APP + "public/index.html", "<html></html>")
        archive.writestr(APP + "capacitor.config.json", "{}")
    digest = hashlib.sha256(package.read_bytes()).hexdigest()
    (tmp_path / "SHA256SUMS.txt").write_text(f"{digest}  {package.name}\n")
    return package


def test_only_one_official_ipa(ipa: Path) -> None:
    verify_artifacts(ipa.parent)
    (ipa.parent / "extra.IPA").write_bytes(ipa.read_bytes())
    with pytest.raises(ValueError, match="exactly one"):
        verify_artifacts(ipa.parent)


def test_reject_stale_manifest(ipa: Path) -> None:
    with (ipa.parent / "SHA256SUMS.txt").open("a") as manifest:
        manifest.write("extra entry\n")
    with pytest.raises(ValueError, match="checksum mismatch"):
        verify_artifacts(ipa.parent)


def test_reject_unexpected_settings(ipa: Path) -> None:
    with zipfile.ZipFile(ipa, "a") as archive:
        archive.writestr(APP + "Settings.bundle/Root.plist", plistlib.dumps({}))
    with pytest.raises(ValueError, match="unexpected settings"):
        verify_artifacts(ipa.parent)


def test_require_official_filename(ipa: Path) -> None:
    ipa.rename(ipa.parent / "different.ipa")
    with pytest.raises(ValueError, match="unexpected filename"):
        verify_artifacts(ipa.parent)
