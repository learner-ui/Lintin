#!/usr/bin/env python3
"""Build a device app and package an unsigned IPA for user signing.

Usage: python3 scripts/package-unsigned.py [--build 2026101601] [--label playback-performance]

The build number defaults to today's date plus a two-digit sequence after the one recorded in
the Xcode project, and is written back there so the next package never reuses it.
"""

import argparse
import datetime
import plistlib
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PROJECT = ROOT / "ios/App/App.xcodeproj/project.pbxproj"
BUILD_SETTING = re.compile(r"CURRENT_PROJECT_VERSION = (\d+);")
# Copy and archive without resource forks, extended attributes or quarantine: otherwise ditto
# stores them as `._*` AppleDouble entries inside the app bundle.
CLEAN_COPY = ("--norsrc", "--noextattr", "--noqtn")


def run(*args: str) -> None:
    subprocess.run(args, cwd=ROOT, check=True)


def next_build(text: str) -> str:
    today = datetime.date.today().strftime("%Y%m%d")
    recorded = max(BUILD_SETTING.findall(text), default="")
    if recorded.startswith(today) and len(recorded) == 10:
        return str(int(recorded) + 1)
    return today + "01"


def record_build(build: str) -> None:
    text = PROJECT.read_text()
    updated, count = BUILD_SETTING.subn(f"CURRENT_PROJECT_VERSION = {build};", text)
    assert count >= 2, "Debug and Release build settings expected"
    if updated != text:
        PROJECT.write_text(updated)


def assert_clean_archive(ipa: Path) -> None:
    with zipfile.ZipFile(ipa) as archive:
        names = archive.namelist()
        assert archive.testzip() is None, "corrupt entry in IPA"
    junk = [name for name in names if "__MACOSX" in name or Path(name).name.startswith("._")]
    assert not junk, f"{len(junk)} AppleDouble/metadata entries in IPA, e.g. {junk[:3]}"
    assert any(name.startswith("Payload/App.app/public/index.html") for name in names)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--build", help="CFBundleVersion, e.g. 2026101601 (default: next for today)"
    )
    parser.add_argument(
        "--label", default="", help="short file-name label, e.g. playback-performance"
    )
    args = parser.parse_args()
    build = args.build or next_build(PROJECT.read_text())
    assert re.fullmatch(r"\d{10}", build), "build number must be YYYYMMDDNN"
    assert re.fullmatch(r"[a-z0-9-]*", args.label), "label: lowercase letters, digits and hyphens"
    record_build(build)

    run("npm", "run", "ios:sync")
    run("node", "scripts/check-bundle-boundary.mjs")
    derived = ROOT / "build" / "release"
    run(
        "xcodebuild", "-project", "ios/App/App.xcodeproj", "-scheme", "App",
        "-configuration", "Release", "-sdk", "iphoneos",
        "-destination", "generic/platform=iOS", "-derivedDataPath", str(derived),
        "CODE_SIGNING_ALLOWED=NO", "build",
    )
    app = derived / "Build/Products/Release-iphoneos/App.app"
    info = plistlib.loads((app / "Info.plist").read_bytes())
    assert info["CFBundleIdentifier"] == "app.wind4557.anteater5891"
    assert info["BGTaskSchedulerPermittedIdentifiers"] == [
        info["CFBundleIdentifier"] + ".ai-processing.*"
    ]
    assert info["CFBundleVersion"] == build, (info["CFBundleVersion"], build)
    assert "iPhoneOS" in info["CFBundleSupportedPlatforms"]
    assert (app / info["CFBundleExecutable"]).is_file()
    assert (app / "public/index.html").is_file()
    output = ROOT / "build/ipa"
    output.mkdir(parents=True, exist_ok=True)
    for edition in ("official", "self-hosted"):
        name = "-".join(part for part in ("Lintin", build, args.label, edition, "unsigned") if part)
        archive_edition(app, output, name, edition)


def archive_edition(app: Path, output: Path, name: str, edition: str) -> None:
    ipa = output / f"{name}.ipa"
    with tempfile.TemporaryDirectory(prefix="lintin-ipa-") as stage:
        payload = Path(stage) / "Payload"
        payload.mkdir()
        run("ditto", *CLEAN_COPY, str(app), str(payload / "App.app"))
        copy = payload / "App.app"
        info = plistlib.loads((copy / "Info.plist").read_bytes())
        info["LintinSelfHosted"] = edition == "self-hosted"
        # SceneDelegate owns the initial controller. Avoid loading a WebView
        # from a storyboard before the self-hosted destination is known.
        info.pop("UIMainStoryboardFile", None)
        scenes = info["UIApplicationSceneManifest"]["UISceneConfigurations"]
        for scene in scenes["UIWindowSceneSessionRoleApplication"]:
            scene.pop("UISceneStoryboardFile", None)
        if edition == "self-hosted":
            info["CFBundleDisplayName"] = "Lintin 自建"
            settings = copy / "Settings.bundle"
            settings.mkdir()
            toggle = {
                "Type": "PSToggleSwitchSpecifier",
                "Title": "下次冷启动时更换服务器",
                "Key": "LintinChangeServer",
                "DefaultValue": False,
            }
            content = plistlib.dumps({"PreferenceSpecifiers": [toggle]})
            (settings / "Root.plist").write_bytes(content)
        (copy / "Info.plist").write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
        run("ditto", "-c", "-k", *CLEAN_COPY, "--keepParent", str(payload), str(ipa))
    assert_clean_archive(ipa)
    print(f"Unsigned IPA (requires user signing): {ipa}")


if __name__ == "__main__":
    main()
