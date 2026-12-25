"""Private, atomic checkpoints for one AssemblyAI audio/model/config identity."""

import fcntl
import json
import os
import tempfile
from contextlib import contextmanager
from pathlib import Path
from typing import Any


class AssemblyAICheckpoint:
    def __init__(self, root: Path, identity: str) -> None:
        self.root = root.resolve()
        if len(identity) != 64 or any(c not in "0123456789abcdef" for c in identity):
            raise ValueError("Invalid ASR checkpoint identity")
        self.path = self.root / f"{identity}.json"

    @contextmanager
    def lock(self):
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd = os.open(self.path.with_suffix(".lock"), os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "w") as stream:
            try:
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as exc:
                raise ValueError("This audio already has an active AssemblyAI request") from exc
            try:
                yield
            finally:
                fcntl.flock(stream, fcntl.LOCK_UN)

    def read(self) -> dict[str, Any] | None:
        if not self.path.exists():
            return None
        if self.path.is_symlink():
            raise ValueError("ASR checkpoint must be a managed regular file")
        value = json.loads(self.path.read_bytes())
        if not isinstance(value, dict) or value.get("state") not in {
            "submitting",
            "accepted",
            "rejected",
        }:
            raise ValueError("Invalid ASR checkpoint; refusing to submit again")
        return value

    def write(self, value: dict[str, Any]) -> None:
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd, name = tempfile.mkstemp(prefix=".checkpoint-", dir=self.root)
        try:
            with os.fdopen(fd, "w") as stream:
                json.dump(value, stream, ensure_ascii=False)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(name, self.path)
        finally:
            Path(name).unlink(missing_ok=True)
