"""Validate the Uni client wire format with the shared protocol test dependencies."""
import json
from pathlib import Path
import subprocess
import unittest

from jsonschema import Draft202012Validator

HERE = Path(__file__).resolve().parent


class Commands(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        schema = json.loads((HERE.parents[1] / "bridge/command.schema.json").read_text())
        Draft202012Validator.check_schema(schema)
        cls.validator = Draft202012Validator(schema)
        cls.frames = json.loads(subprocess.check_output(["node", str(HERE / "commands.js")]))

    def frame(self, op, **fields):
        return next(item for item in self.frames if item["op"] == op and fields.items() <= item.items())

    def test_client_frames(self):
        self.assertEqual({frame["op"] for frame in self.frames}, set(
            "init status baseline debug show expand collapse hide log marker http body response finish "
            "abandon socket socketEvent socketMessage socketResult read value diagnostics dispose "
            "statistics metricKit recoverSignals installSignals".split()))
        for frame in self.frames:
            with self.subTest(op=frame["op"]):
                self.validator.validate(frame)
        self.assertNotIn("never transmitted", json.dumps(self.frames))

    def test_compatibility_and_limits(self):
        init = self.frame("init")
        self.assertFalse(init["appWideDiagnostics"])
        self.validator.validate(dict(init, appWideDiagnostics=True))
        self.validator.validate({key: value for key, value in init.items() if key != "appWideDiagnostics"})
        for mode in ("legacy", "uts", "x", "react-native"):
            self.validator.validate(dict(init, mode=mode))
        for change in ({"v": 1}, {"v": "2"}, {"appWideDiagnostics": 1}, {"lease": init["owner"]}, {"mode": "web"}, {"debug": 1},
                       {"durationMillis": 86400001}, {"storageKeys": ["x", "x"]}, {"extra": True}):
            self.assertFalse(self.validator.is_valid(dict(init, **change)), change)

    def test_processed_payloads_keep_original_counts_only_for_text(self):
        for op in ("body", "socketMessage"):
            frame = self.frame(op, text="x")
            self.assertEqual(frame["processedFromBytes"], 10)
            self.validator.validate(dict(frame, processedFromBytes=0))
            self.validator.validate(dict(frame, processedFromBytes=24576))
            for invalid in (-1, True, 24577, "13"):
                self.assertFalse(self.validator.is_valid(dict(frame, processedFromBytes=invalid)))
        self.assertNotIn("processedFromBytes", self.frame("body", text="{}"))
        binary = self.frame("socketMessage", bytes=10)
        self.assertFalse(self.validator.is_valid(dict(binary, processedFromBytes=10)))
        self.assertNotIn("教材", json.dumps(self.frames, ensure_ascii=False))

    def test_extended_evidence(self):
        for frame in (dict(self.frame("init"), bodyByteLimit=0), dict(self.frame("init"), messageByteLimit=65537),
                      dict(self.frame("log", privateText=True), context=[["", "string", "leak"]]),
                      dict(self.frame("log", privateText=False), context=[["n", "bigint", "1"]]),
                      dict(self.frame("marker", privateText=True), message="leak"),
                      dict(self.frame("finish", state="completed"), phases=[["dns", -2, ""]]),
                      dict(self.frame("socketMessage", direction="incoming"), outcome="queued"),
                      dict(self.frame("socketResult", outcome="sent"), failure="unknown"),
                      dict(self.frame("socketResult", outcome="sent"), outcome="failed")):
            self.assertFalse(self.validator.is_valid(frame), frame)

    def test_privacy_and_lifecycle(self):
        private = self.frame("log", privateText=True)
        failed = self.frame("finish", state="failed").copy()
        del failed["failure"]
        missing = self.frame("value", kind="missing")
        for frame in (dict(private, message="leak"), dict(private, type="leak"), failed,
                      dict(self.frame("response"), token=""), dict(self.frame("response"), statusCode=0),
                      dict(self.frame("body"), text="a" * 8193), dict(self.frame("socketMessage"), bytes=1),
                      dict(self.frame("socketEvent", kind="opened"), closeCode=1000), dict(missing, text="owned"),
                      dict(self.frame("finish", state="completed"), failure="timeout")):
            with self.subTest(op=frame["op"]):
                self.assertFalse(self.validator.is_valid(frame))


if __name__ == "__main__":
    unittest.main()
