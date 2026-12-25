"""Fault harness must fail closed before signalling an unrelated process."""
import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch

path = Path(__file__).resolve().parents[1] / "scripts/check-web-content-recovery.py"
spec = importlib.util.spec_from_file_location("recovery", path)
recovery = importlib.util.module_from_spec(spec)
spec.loader.exec_module(recovery)


class RecoveryOwnershipTests(unittest.TestCase):
    def resolve(self, listing=None, domain=None, command=None):
        listing = listing or "123 0 UIKitApplication:app.lintin.mobile[abc][rb-legacy]\n"
        if domain is None:
            domain = (f"originator = /Devices/{recovery.DEVICE}/"
                      "data/Containers/Bundle/Application/A/App.app\n"
                      "services = {\n 456 - com.apple.WebKit.WebContent.ABCD\n}\n")
        command = command or "/Library/CoreSimulator/Runtime/WebContentExtension.appex/content"
        with patch.object(recovery, "simulator", side_effect=[listing, domain]), patch.object(
            recovery.subprocess, "check_output", return_value=command
        ):
            return recovery.app_and_content()

    def test_selects_only_owned_content(self):
        self.assertEqual(self.resolve(), (123, 456))

    def test_rejects_multiple_app_processes(self):
        with self.assertRaises(RuntimeError):
            self.resolve(listing="123 0 UIKitApplication:app.lintin.mobile[a]\n"
                                 "789 0 UIKitApplication:app.lintin.mobile[b]\n")

    def test_rejects_other_simulator(self):
        with self.assertRaises(RuntimeError):
            self.resolve(domain="originator = /Devices/OTHER/data/Containers/Bundle/Application/A\n"
                                "456 - com.apple.WebKit.WebContent.ABCD\n")

    def test_rejects_multiple_web_content_processes(self):
        with self.assertRaises(RuntimeError):
            self.resolve(domain=f"/Devices/{recovery.DEVICE}/data/Containers/Bundle/Application/A\n"
                                "456 - com.apple.WebKit.WebContent.ABCD\n"
                                "789 - com.apple.WebKit.WebContent.EFGH\n")

    def test_rejects_host_webkit(self):
        with self.assertRaises(RuntimeError):
            self.resolve(command="/System/Library/Frameworks/WebKit.framework/WebContent")


if __name__ == "__main__":
    unittest.main()
