from experiments.knowledge_reference_lab.takeaways_model_replay import ReplayProvider
from podcast_news_lab.ai.provider_service import AIProviderService, ConfiguredAIProvider
from podcast_news_lab.ai_provider import ProviderSettings


def test_replay_model_changes_request_and_audit_without_mutating_profile(monkeypatch):
    original = ConfiguredAIProvider(
        settings=ProviderSettings(
            "CPA", "http://localhost/v1", "chat_completions", "gemini", "default"
        ),
        profile={"id": 7, "model": "gemini", "reasoning_effort": "default"},
        api_key="test-only-placeholder",
    )
    monkeypatch.setattr(AIProviderService, "configured", lambda self, **kwargs: original)
    provider = ReplayProvider(None, None)
    provider.replay_model = "gpt-5.6-luna"
    actual = provider.configured(provider_id=7)
    assert actual.settings.model == actual.profile["model"] == "gpt-5.6-luna"
    assert original.settings.model == original.profile["model"] == "gemini"
    assert actual.settings.api_mode == original.settings.api_mode
    assert actual.settings.reasoning_effort == original.settings.reasoning_effort
    assert actual.api_key == original.api_key
