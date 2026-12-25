from __future__ import annotations

from dataclasses import dataclass, field

from codeleaf import __version__
from codeleaf.common.config import Env


@dataclass(frozen=True)
class GroqSettings:
    api_key: str = field(default="", repr=False)
    model: str = "openai/gpt-oss-120b"
    url: str = "https://api.groq.com/openai/v1/chat/completions"


@dataclass(frozen=True)
class GeminiSettings:
    api_key: str = field(default="", repr=False)
    model: str = "gemini-flash-latest"
    base_url: str = "https://generativelanguage.googleapis.com/v1beta"


@dataclass(frozen=True)
class AssistantConfig:
    provider: str = "auto"
    fallbacks: tuple[str, ...] = ("groq",)
    groq: GroqSettings = field(default_factory=GroqSettings)
    gemini: GeminiSettings = field(default_factory=GeminiSettings)
    timeout_seconds: float = 30
    total_budget_seconds: float = 50
    max_concurrent: int = 2
    min_interval_seconds: float = 1.5
    temperature: float = 0.2
    max_tokens: int = 4096
    #: Groq sits behind Cloudflare, which rejects default HTTP-library agents (error 1010).
    user_agent: str = f"CodeLeaf/{__version__} (code-review assistant)"

    @classmethod
    def from_env(cls, env: Env) -> AssistantConfig:
        defaults_groq, defaults_gemini = GroqSettings(), GeminiSettings()
        return cls(
            provider=env.str("AI_PROVIDER", default="auto").lower(),
            fallbacks=env.list("AI_PROVIDER_FALLBACKS", default=("groq",)),
            groq=GroqSettings(
                api_key=env.str("GROQ_API_KEY"),
                model=env.str("GROQ_MODEL", default=defaults_groq.model),
                url=env.str("GROQ_BASE_URL", default=defaults_groq.url).rstrip("/"),
            ),
            gemini=GeminiSettings(
                api_key=env.str("GEMINI_API_KEY"),
                model=env.str("GEMINI_MODEL", default=defaults_gemini.model),
                base_url=env.str("GEMINI_BASE_URL", default=defaults_gemini.base_url).rstrip("/"),
            ),
            timeout_seconds=env.float("AI_TIMEOUT_SECONDS", "GEMINI_TIMEOUT_SECONDS", default=30, minimum=10,
                                      maximum=300),
            total_budget_seconds=env.float("AI_TOTAL_BUDGET_SECONDS", default=50, minimum=15, maximum=600),
            max_concurrent=env.int("AI_MAX_CONCURRENT", "GEMINI_MAX_CONCURRENT", default=2, minimum=1, maximum=32),
            min_interval_seconds=env.float("AI_MIN_INTERVAL_SECONDS", "GEMINI_MIN_INTERVAL_SECONDS", default=1.5,
                                           minimum=0, maximum=60),
            user_agent=env.str("AI_USER_AGENT", default=cls.user_agent),
        )
