"""Check the Git index and both unsigned iOS artifacts before attaching them to a release."""

import argparse
import hashlib
import json
import plistlib
import re
import struct
import subprocess
import zipfile
from pathlib import Path, PurePosixPath

APP = "Payload/App.app/"
PRIVATE_FILE = re.compile(
    r"(?i)(^|/)(\.env(?!\.example$)[^/]*|config\.toml|\.DS_Store|secrets|xcuserdata|"
    r"__MACOSX|\.understand-anything|_CodeSignature|\.git|node_modules|\.venv|\.build)(/|$)"
    r"|\.(p12|p8|pem|key|mobileprovision|cer|db|sqlite3?(-wal|-shm)?|ipa|mp3|m4a|wav|log|map)$"
)
PERSONAL = re.compile(
    rb"/Users/[a-zA-Z0-9._-]+/|[0-9]{5,12}@[qQ][qQ][.][cC][oO][mM]|"
    rb"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|"
    rb"\b(?:gh[pousr]_|sk-proj-|github_pat_)[a-zA-Z0-9_-]{20,}",
)


def require(ok: bool, message: str) -> None:
    if not ok:
        raise ValueError(message)


def check_path(name: str) -> None:
    path = PurePosixPath(name)
    require(not path.is_absolute() and ".." not in path.parts and "\\" not in name, name)
    require(not PRIVATE_FILE.search(name), f"private file type: {name}")


def verify_index() -> None:
    filenames = subprocess.check_output(["git", "ls-files", "-z"]).decode().split("\0")[:-1]
    require("LICENSE" in filenames and "README.md" in filenames, "run from repository root")
    for name in filenames:
        check_path(name)
        require(not name.startswith(("data/", "artifacts/", "backups/")), name)
        require(not Path(name).is_symlink(), name)
    subprocess.run(["git", "diff", "--exit-code", "--quiet"], check=True)
    for name in filenames:
        require(not PERSONAL.search(Path(name).read_bytes()), f"review sensitive text: {name}")
    print(f"Checked {len(filenames)} tracked files.")


def verify_ipa(path: Path, custom: bool) -> tuple[str, dict[str, bytes]]:
    shared = {}
    with zipfile.ZipFile(path) as archive:
        names = archive.namelist()
        require(len(names) == len(set(names)) and archive.testzip() is None, "duplicate or bad ZIP")
        for entry in archive.infolist():
            name = entry.filename
            check_path(name)
            require(name == "Payload/" or name.startswith(APP), name)
            require((entry.external_attr >> 16) & 0o170000 != 0o120000, name)
            data = archive.read(entry)
            require(not PERSONAL.search(data), f"review sensitive text: {name}")
            if name != APP + "Info.plist" and not name.startswith(APP + "Settings.bundle/"):
                shared[name] = hashlib.sha256(data).digest()
        info = plistlib.loads(archive.read(APP + "Info.plist"))
        require(info["CFBundleIdentifier"] == "app.wind4557.anteater5891", "bundle identifier")
        require(info["CFBundleSupportedPlatforms"] == ["iPhoneOS"], "not a device build")
        require(info["LintinSelfHosted"] is custom, "edition mismatch")
        require((APP + "Settings.bundle/Root.plist" in names) == custom, "settings mismatch")
        require(APP + "public/index.html" in names, "missing bundled interface")
        config = json.loads(archive.read(APP + "capacitor.config.json"))
        require(not config.get("server", {}).get("url"), "remote entry point")
        executable = archive.read(APP + info["CFBundleExecutable"])
        magic, cpu = struct.unpack_from("<II", executable)
        require((magic, cpu) == (0xFEEDFACF, 0x0100000C), "expected arm64 Mach-O")
        offset = 32
        for _ in range(struct.unpack_from("<I", executable, 16)[0]):
            command, size = struct.unpack_from("<II", executable, offset)
            require(command != 0x1D and size >= 8, "signed or invalid Mach-O")
            offset += size
        return info["CFBundleVersion"], shared


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path, help="folder with two IPAs and SHA256SUMS.txt")
    root = parser.parse_args().release
    verify_index()
    files = sorted(root.glob("*.ipa"))
    require(len(files) == 2, "expected two IPAs")
    sums = "".join(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in files)
    require(sums == (root / "SHA256SUMS.txt").read_text(), "checksum mismatch")
    version, shared = verify_ipa(files[0], False)
    require(verify_ipa(files[1], True) == (version, shared), "different builds or payloads")
    for path, edition in zip(files, ("official", "self-hosted"), strict=True):
        require(path.name == f"Lintin-{version}-{edition}-unsigned.ipa", "unexpected filename")
    print(f"Build {version}: verified both editions, shared resources and checksums.")


if __name__ == "__main__":
    main()
