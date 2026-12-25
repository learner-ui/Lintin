"""Account identity erasure with confined, retryable managed-file cleanup."""

from __future__ import annotations

import asyncio
import json
import logging
from contextlib import asynccontextmanager, suppress
from pathlib import Path

from podcast_news_lab.accounts.credential_service import CredentialService
from podcast_news_lab.accounts.erasure_store import AccountErasureBlocked, AccountErasureStore

LOGGER = logging.getLogger(__name__)


class AccountErasureService:
    def __init__(
        self, store: AccountErasureStore, credentials: CredentialService, data_root: Path
    ) -> None:
        self.store = store
        self.credentials = credentials
        self.root = data_root.resolve()

    def _path(self, value: str) -> Path:
        path = Path(value)
        path = path if path.is_absolute() else self.root / path
        resolved = path.resolve()
        if (
            not path.is_relative_to(self.root)
            or not resolved.is_relative_to(self.root)
            or resolved == self.root
        ):
            raise AccountErasureBlocked("账户文件位置异常，请联系管理员。")
        relative = resolved.relative_to(self.root)
        if (
            relative.parts[0] == "secrets"
            or any(part.startswith(".") for part in relative.parts)
            or ".sqlite" in relative.name
            or path.is_dir()
        ):
            raise AccountErasureBlocked("账户文件位置异常，请联系管理员。")
        return path

    def request_code(self, user_id: int, *, requester: str | None) -> None:
        profile = self.credentials.profile(user_id)
        if not profile["can_delete"]:
            raise AccountErasureBlocked("当前账号承担服务器管理职责，不能自助删除。")
        self.credentials.send_code(profile["email"], "account_delete", requester=requester)

    @staticmethod
    def _identity(path: Path) -> str:
        try:
            stat = path.lstat()
        except FileNotFoundError:
            return ""
        return json.dumps([stat.st_dev, stat.st_ino, stat.st_mtime_ns, stat.st_size])

    def erase(self, user_id: int, code: str) -> bool:
        profile = self.credentials.profile(user_id)
        user, pending = self.credentials.verified_code(profile["email"], code, "account_delete")
        if user.id != user_id:
            raise AccountErasureBlocked("账号身份不一致。")
        accounts = self.credentials.accounts
        with self.store.erasing(
            user_id,
            pending.id,
            accounts._keyed(f"welcome:{user.email}"),
            accounts.clock().isoformat(),
        ) as plan:
            # Do not unlink files that still have a live reference from another
            # account/shared episode, including references through symlinks.
            retained = {
                (Path(value) if Path(value).is_absolute() else self.root / value).resolve()
                for value in plan.retained_paths
                if value
            }
            for value in plan.paths:
                path = self._path(value)
                if path.resolve() not in retained:
                    plan.remove_files.append((str(path), self._identity(path)))
        self.cleanup_pending()
        return self.store.pending_for(user_id)

    def cleanup_pending(self) -> None:
        for value, expected in self.store.pending_files():
            try:
                path = self._path(value)
                if (
                    expected
                    and self._identity(path) == expected
                    and not self.store.referenced(value, str(path.relative_to(self.root)))
                ):
                    path.unlink(missing_ok=True)
                self.store.cleaned(value)
            except (OSError, AccountErasureBlocked) as error:
                self.store.failed(value, type(error).__name__)
                LOGGER.warning("Account erasure file cleanup will retry: %s", type(error).__name__)

    async def _maintenance(self) -> None:
        while True:
            await asyncio.sleep(60)
            await asyncio.to_thread(self.cleanup_pending)

    @asynccontextmanager
    async def lifespan(self, _app):
        task = asyncio.create_task(self._maintenance())
        try:
            yield
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
