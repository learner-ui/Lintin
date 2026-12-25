#!/usr/bin/env python3
"""Read-only App ID audit after third-party signing. Never reads signing keys.

Apple TN2415 requires the signature application-identifier to include the full
Bundle ID. This audit does not replace certificate/signature or device checks.
"""

from __future__ import annotations

import argparse
import json
import plistlib
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path


def compare_identity(bundle: str, application: str | None, profile: str | None) -> dict:
    if not isinstance(bundle, str) or not bundle:
        raise ValueError("Missing Bundle ID")
    application = application if isinstance(application, str) else None
    profile = profile if isinstance(profile, str) else None
    signed_bundle = application.split(".", 1)[1] if application and "." in application else None
    matches = signed_bundle == bundle
    allows = (
        None
        if not profile or not application
        else (
            application.startswith(profile[:-1])
            if profile.endswith(".*")
            else profile == application
        )
    )
    return {
        "bundle_id": bundle,
        "signature_application_id": application,
        "signature_matches_bundle": matches,
        "profile_application_id": profile,
        "profile_allows_signature": allows,
        "identity_check_passed": matches and allows is True,
        "cryptographic_signature_verified": False,
    }


def plist_from_output(data: bytes) -> dict:
    start, end = data.find(b"<?xml"), data.find(b"</plist>")
    if start < 0 or end < 0:
        return {}
    value = plistlib.loads(data[start : end + len(b"</plist>")])
    return value if isinstance(value, dict) else {}


def inspect(ipa: Path) -> dict:
    with (
        zipfile.ZipFile(ipa) as archive,
        tempfile.TemporaryDirectory(prefix="lintin-signature-audit-") as temp,
    ):
        entries = [
            name
            for name in archive.namelist()
            if re.fullmatch(r"Payload/[^/]+\.app/Info\.plist", name)
        ]
        if len(entries) != 1:
            raise ValueError("Expected exactly one main app")
        info = plistlib.loads(archive.read(entries[0]))
        executable = info["CFBundleExecutable"]
        if (
            not isinstance(executable, str)
            or Path(executable).name != executable
            or executable in (".", "..")
        ):
            raise ValueError("Invalid executable name")
        prefix = entries[0].removesuffix("Info.plist")
        if archive.getinfo(prefix + executable).file_size > 256 * 1024 * 1024:
            raise ValueError("Main executable exceeds audit size limit")
        binary = Path(temp) / "main-executable"
        binary.write_bytes(archive.read(prefix + executable))
        signed = subprocess.run(
            ["codesign", "-d", "--entitlements", "-", "--xml", str(binary)],
            capture_output=True,
            timeout=20,
        )
        entitlements = plist_from_output(signed.stdout) if signed.returncode == 0 else {}
        profile_id = None
        profile_name = prefix + "embedded.mobileprovision"
        if profile_name in archive.namelist():
            if archive.getinfo(profile_name).file_size > 4 * 1024 * 1024:
                raise ValueError("Provisioning profile exceeds audit size limit")
            profile_file = Path(temp) / "embedded.mobileprovision"
            profile_file.write_bytes(archive.read(profile_name))
            decoded = subprocess.run(
                ["security", "cms", "-D", "-i", str(profile_file)], capture_output=True, timeout=20
            )
            if decoded.returncode == 0:
                profile_id = (
                    plist_from_output(decoded.stdout)
                    .get("Entitlements", {})
                    .get("application-identifier")
                )
        result = compare_identity(
            info["CFBundleIdentifier"], entitlements.get("application-identifier"), profile_id
        )
        result["build"] = info.get("CFBundleVersion")
        return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ipa", type=Path)
    args = parser.parse_args()
    try:
        result = inspect(args.ipa)
    except (ValueError, KeyError, OSError, zipfile.BadZipFile, subprocess.TimeoutExpired):
        print(json.dumps({"error": "Unable to read app identity from this IPA"}))
        return 2
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["identity_check_passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
