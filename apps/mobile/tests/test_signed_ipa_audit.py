"""Identity-only tests, including a disposable ad-hoc signed Mach-O fixture."""

import importlib.util
import plistlib
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "ipa_audit", Path(__file__).resolve().parents[1] / "scripts/audit-signed-ipa.py"
)
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


class SignedIPAAuditTests(unittest.TestCase):
    def test_identity_requires_exact_bundle_and_profile_permission(self):
        self.assertTrue(
            audit.compare_identity("app.lintin.mobile", "PREFIX.app.lintin.mobile", "PREFIX.*")[
                "identity_check_passed"
            ]
        )
        for signature, profile in [
            ("PREFIX.app.wind4557.anteater5891", "PREFIX.*"),
            ("PREFIX.other.app.lintin.mobile", "PREFIX.*"),
            ("PREFIX.app.lintin.mobile", "PREFIX.app.other"),
            (None, None),
        ]:
            self.assertFalse(
                audit.compare_identity("app.lintin.mobile", signature, profile)[
                    "identity_check_passed"
                ]
            )

    def test_extracts_mismatch_from_a_real_signature_without_running_the_binary(self):
        with tempfile.TemporaryDirectory(prefix="lintin-audit-test-") as directory:
            root = Path(directory)
            binary, entitlements, ipa = (
                root / "App",
                root / "entitlements.plist",
                root / "fixture.ipa",
            )
            subprocess.run(
                ["xcrun", "clang", "-x", "c", "-o", str(binary), "-"],
                input=b"int main(void) { return 0; }",
                check=True,
                capture_output=True,
            )
            entitlements.write_bytes(
                plistlib.dumps({"application-identifier": "PREFIX.app.wind4557.anteater5891"})
            )
            subprocess.run(
                [
                    "codesign",
                    "--force",
                    "--sign",
                    "-",
                    "--entitlements",
                    str(entitlements),
                    str(binary),
                ],
                check=True,
                capture_output=True,
            )
            with zipfile.ZipFile(ipa, "w") as archive:
                archive.write(binary, "Payload/App.app/App")
                archive.writestr(
                    "Payload/App.app/Info.plist",
                    plistlib.dumps(
                        {
                            "CFBundleExecutable": "App",
                            "CFBundleIdentifier": "app.lintin.mobile",
                            "CFBundleVersion": "fixture",
                        }
                    ),
                )
            report = audit.inspect(ipa)
            self.assertEqual(report["signature_application_id"], "PREFIX.app.wind4557.anteater5891")
            self.assertFalse(report["signature_matches_bundle"])
            self.assertFalse(report["identity_check_passed"])


if __name__ == "__main__":
    unittest.main()
