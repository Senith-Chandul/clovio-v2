import httpx
from pydantic import BaseModel

from app.core.config import settings
from app.services import llm


class Answer(BaseModel):
    answer: str


def test_a_rate_limited_model_hands_over_to_the_fallback_at_once(monkeypatch):
    monkeypatch.setattr(settings, "DEEPSEEK_API_KEY", "")
    monkeypatch.setattr(settings, "GROQ_API_KEY", "test-key")
    monkeypatch.setattr(settings, "AI_MODEL", "big")
    monkeypatch.setattr(settings, "AI_FALLBACK_MODEL", "small")
    asked, slept = [], []
    monkeypatch.setattr(llm.time, "sleep", slept.append)

    def ask(url, key, model, system, user):
        asked.append(model)
        if model == "big":
            request = httpx.Request("POST", url)
            raise httpx.HTTPStatusError("429", request=request, response=httpx.Response(429, request=request, headers={"retry-after": "30"}))
        return '{"answer": "ok"}'

    monkeypatch.setattr(llm, "_ask", ask)
    assert llm.complete_json("s", "u", Answer).answer == "ok"
    assert asked == ["big", "small"]  # no second try of the limited model
    assert slept == []  # and no 30-second wait: the other model answers straight away
