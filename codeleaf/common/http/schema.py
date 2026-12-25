"""Base class for request and response models.

Python code uses snake_case; JSON on the wire uses camelCase. Every API model
inherits :class:`ApiModel`, so the conversion is uniform across services.
"""

from __future__ import annotations

from typing import Generic, TypeVar

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

T = TypeVar("T")


class ApiModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="ignore",
                              str_strip_whitespace=True)

    def dump(self) -> dict:
        return self.model_dump(by_alias=True, mode="json")


class PageOut(ApiModel, Generic[T]):
    """Standard list response: ``{"items": [...], "nextCursor": ..., "total": ...}``."""

    items: list[T]
    next_cursor: str | None = None
    total: int | None = None


class ErrorBody(ApiModel):
    code: str
    message: str
    details: dict | None = None


class ErrorResponse(ApiModel):
    error: ErrorBody
