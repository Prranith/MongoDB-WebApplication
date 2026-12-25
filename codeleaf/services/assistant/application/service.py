"""The code-review use case."""

from __future__ import annotations

from codeleaf.common.logging import get_logger
from codeleaf.services.assistant.application.fallback import FallbackChain
from codeleaf.services.assistant.domain.model import Review, ReviewRequest
from codeleaf.services.assistant.domain.parsing import ReviewParser
from codeleaf.services.assistant.domain.prompt import PromptBuilder

log = get_logger(__name__)


class ReviewService:
    def __init__(self, chain: FallbackChain, prompts: PromptBuilder, parser: ReviewParser) -> None:
        self._chain = chain
        self._prompts = prompts
        self._parser = parser

    def review(self, request: ReviewRequest) -> Review:
        """Blocking: call from a worker thread, never on the event loop."""
        completion = self._chain.complete(self._prompts.build(request))
        log.info("ai_review_completed", provider=completion.provider, language=request.language,
                 code_chars=len(request.code), auto_fix=request.auto_fix)
        return Review(completion.provider, self._parser.parse(completion.text, auto_fix=request.auto_fix))
