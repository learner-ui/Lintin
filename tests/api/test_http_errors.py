from __future__ import annotations

import httpx
import pytest

from podcast_news_lab.api.http_errors import ai_provider_error_detail


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (524, "第三方模型服务处理超时（524）。现有摘要未被修改；请稍后点击“重新生成”重试。"),
        (503, "第三方模型服务器当前负载过高（503）。现有摘要未被修改；请稍后重试。"),
        (429, "第三方模型请求过于频繁（429）。现有摘要未被修改；请稍后重试。"),
        (502, "第三方模型网关暂时不可用（502）。现有摘要未被修改；请稍后重试。"),
        (504, "第三方模型网关暂时不可用（504）。现有摘要未被修改；请稍后重试。"),
        (400, "第三方模型请求失败（HTTP 400）。现有摘要未被修改。"),
    ],
)
def test_ai_provider_http_status_messages_remain_stable(status: int, expected: str) -> None:
    request = httpx.Request("POST", "https://provider.invalid/v1/chat")
    response = httpx.Response(status, request=request)

    assert ai_provider_error_detail(
        httpx.HTTPStatusError("provider failure", request=request, response=response)
    ) == expected


def test_ai_provider_timeout_and_unknown_messages_remain_stable() -> None:
    request = httpx.Request("POST", "https://provider.invalid/v1/chat")

    assert ai_provider_error_detail(httpx.ReadTimeout("timed out", request=request)) == (
        "第三方模型响应超时。现有摘要未被修改；请稍后重试。"
    )
    assert ai_provider_error_detail(RuntimeError("unexpected")) == (
        "AI 生成失败。现有摘要未被修改，请检查模型服务后重试。"
    )
