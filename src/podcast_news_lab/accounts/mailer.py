"""Login-code delivery. Credentials come from the server environment, never the database."""

from __future__ import annotations

import logging
import smtplib
import ssl
from collections.abc import Mapping
from dataclasses import dataclass, field
from email.message import EmailMessage
from pathlib import Path
from typing import Protocol

LOGGER = logging.getLogger(__name__)


class Mailer(Protocol):
    def send_login_code(self, email: str, code: str, *, minutes: int) -> None: ...


def login_code_message(sender: str, email: str, code: str, minutes: int) -> EmailMessage:
    message = EmailMessage()
    message["From"] = sender
    message["To"] = email
    message["Subject"] = f"聆听登录验证码 {code}"
    message.set_content(
        f"你的聆听登录验证码是 {code}，{minutes} 分钟内有效。\n\n"
        "如果不是你本人在登录，请忽略本邮件，你的账号不会有任何变化。\n"
    )
    return message


@dataclass(frozen=True)
class SmtpMailer:
    host: str
    port: int
    username: str
    sender: str
    password: str = field(repr=False)
    timeout_seconds: float = 15

    def send_login_code(self, email: str, code: str, *, minutes: int) -> None:
        message = login_code_message(self.sender, email, code, minutes)
        self._send(message)

    def send_account_code(self, email: str, code: str, *, minutes: int, purpose: str) -> None:
        action = "删除账号" if purpose == "account_delete" else "设置密码"
        message = EmailMessage()
        message["From"] = self.sender
        message["To"] = email
        message["Subject"] = f"聆听{action}验证码 {code}"
        message.set_content(
            f"你正在申请{action}，验证码为 {code}，{minutes} 分钟内有效。\n\n"
            "请勿向他人提供验证码。如果不是你本人操作，请忽略本邮件。\n"
        )
        self._send(message)

    def _send(self, message: EmailMessage) -> None:
        context = ssl.create_default_context()
        if self.port == 465:
            with smtplib.SMTP_SSL(
                self.host, self.port, timeout=self.timeout_seconds, context=context
            ) as client:
                client.login(self.username, self.password)
                client.send_message(message)
            return
        with smtplib.SMTP(self.host, self.port, timeout=self.timeout_seconds) as client:
            client.starttls(context=context)
            client.login(self.username, self.password)
            client.send_message(message)


def smtp_mailer_from_env(env: Mapping[str, str]) -> SmtpMailer | None:
    """Build the mailer only when every setting is present.

    The password is read from a file: systemd ``LoadCredential=smtp-password`` exposes it
    under ``$CREDENTIALS_DIRECTORY``; ``PNLAB_SMTP_PASSWORD_FILE`` overrides the path.
    """

    host = env.get("PNLAB_SMTP_HOST", "").strip()
    if not host:
        return None
    password_file = env.get("PNLAB_SMTP_PASSWORD_FILE") or (
        str(Path(env["CREDENTIALS_DIRECTORY"]) / "smtp-password")
        if env.get("CREDENTIALS_DIRECTORY")
        else ""
    )
    username = env.get("PNLAB_SMTP_USERNAME", "").strip()
    sender = env.get("PNLAB_MAIL_FROM", "").strip() or username
    if not username or not sender:
        raise ValueError("SMTP needs PNLAB_SMTP_USERNAME and PNLAB_MAIL_FROM")
    # The credential is provisioned separately; until it exists the service runs without mail.
    path = Path(password_file) if password_file else None
    password = path.read_text(encoding="utf-8").strip() if path and path.is_file() else ""
    if not password:
        LOGGER.warning("SMTP host is set but the smtp-password credential is missing or empty")
        return None
    return SmtpMailer(
        host=host,
        port=int(env.get("PNLAB_SMTP_PORT", "465")),
        username=username,
        sender=sender,
        password=password,
    )
