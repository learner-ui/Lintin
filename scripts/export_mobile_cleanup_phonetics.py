"""Freeze installed production pypinyin data for its 2–6 Han-character repair rule.

The MIT-licensed data is bundled locally. No network, model or device credentials.
"""

import json
from importlib.metadata import distribution
from pathlib import Path

from pypinyin import lazy_pinyin, phrases_dict, pinyin_dict

ROOT = Path(__file__).resolve().parents[1]


def export() -> None:
    package = distribution("pypinyin")

    def han(text: str) -> bool:
        return all(0x3400 <= ord(c) <= 0x4DBF or 0x4E00 <= ord(c) <= 0x9FFF for c in text)

    characters = {
        chr(key): lazy_pinyin(chr(key))[0]
        for key in sorted(pinyin_dict.pinyin_dict)
        if han(chr(key))
    }
    phrases = {
        key: lazy_pinyin(key)
        for key in sorted(phrases_dict.phrases_dict)
        if 2 <= len(key) <= 6 and han(key)
    }
    output = ROOT / "apps/mobile/native/Sources/LintinCore/Resources/TranscriptCleanup"
    output.mkdir(parents=True, exist_ok=True)
    (output / "Pinyin.json").write_text(
        json.dumps(
            {"version": package.version, "characters": characters, "phrases": phrases},
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
        + "\n"
    )
    license_file = next(f for f in package.files if str(f).endswith("licenses/LICENSE.txt"))
    (output / "LICENSE-pypinyin.txt").write_text(package.locate_file(license_file).read_text())
    print(
        f"Frozen pypinyin {package.version}: {len(characters)} characters, "
        f"{len(phrases)} bounded phrases"
    )


if __name__ == "__main__":
    export()
