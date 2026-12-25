"""Shared HTTP-facing error presentation for application routers."""

from __future__ import annotations

import httpx


def ai_provider_error_detail(exc: Exception) -> str:
    """Return the stable user-facing message for an AI transport failure."""

    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
        if status == 524:
            return "第三方模型服务处理超时（524）。现有摘要未被修改；请稍后点击“重新生成”重试。"
        if status == 503:
            return "第三方模型服务器当前负载过高（503）。现有摘要未被修改；请稍后重试。"
        if status == 429:
            return "第三方模型请求过于频繁（429）。现有摘要未被修改；请稍后重试。"
        if status in {502, 504}:
            return f"第三方模型网关暂时不可用（{status}）。现有摘要未被修改；请稍后重试。"
        return f"第三方模型请求失败（HTTP {status}）。现有摘要未被修改。"
    if isinstance(exc, httpx.TimeoutException):
        return "第三方模型响应超时。现有摘要未被修改；请稍后重试。"
    return "AI 生成失败。现有摘要未被修改，请检查模型服务后重试。"
