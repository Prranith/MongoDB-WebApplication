"""Small helpers shared by the identity repositories."""

from __future__ import annotations

from bson import ObjectId
from bson.errors import InvalidId

from codeleaf.common.clock import as_utc


def object_id(value: str) -> ObjectId | None:
    """Account ids are Mongo ObjectIds; anything else names no account."""
    try:
        return ObjectId(value)
    except (InvalidId, TypeError):
        return None


def user_ref(user_id: str) -> ObjectId | str:
    """How a user id is stored in other collections (ObjectId, as in existing data)."""
    return object_id(user_id) or user_id


aware = as_utc  # stored times: naive values are read as UTC
