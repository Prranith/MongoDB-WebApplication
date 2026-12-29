"""Every feature an administrator can switch off, in one list.

A feature is on unless a switch says otherwise. Add one by adding an entry
here and the routes it covers in :mod:`.routes`; the console, the status
endpoint and the enforcement read both.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType

from codeleaf.contracts.execution import Language

GROUPS: tuple[tuple[str, str], ...] = (
    ("accounts", "Accounts"), ("code", "Code and data"), ("assistant", "AI assistant"), ("exams", "Exams"),
    ("meetings", "Meetings"),
)


@dataclass(frozen=True)
class Feature:
    key: str
    label: str
    description: str        # what switching it off does
    group: str
    message: str            # shown to people when the administrator wrote none
    parent: str = ""        # off when its parent is off
    enabled: bool = True    # the default


SIGNUP, SIGNIN = "signup", "signin"
CODE_RUNS, SQL, MONGO = "code_runs", "sql_playground", "mongo_playground"
ASSISTANT = "assistant"
EXAM_CREATE, EXAM_JOIN = "exam_create", "exam_join"
MEETING_CREATE, MEETING_JOIN = "meeting_create", "meeting_join"

_LANGUAGE_LABELS: Mapping[Language, str] = MappingProxyType({
    Language.PYTHON: "Python", Language.C: "C", Language.CPP: "C++", Language.JAVA: "Java",
    Language.JAVASCRIPT: "JavaScript"})


def language_feature(language: Language) -> str:
    return f"{CODE_RUNS}_{language.value}"


def _languages() -> tuple[Feature, ...]:
    return tuple(Feature(
        language_feature(language), f"{_LANGUAGE_LABELS.get(language, language.value)} runs",
        f"Stops {_LANGUAGE_LABELS.get(language, language.value)} programs in the workspace. Exams are not affected.",
        "code", f"{_LANGUAGE_LABELS.get(language, language.value)} is paused right now. Please try again later.",
        parent=CODE_RUNS) for language in Language)


FEATURES: tuple[Feature, ...] = (
    Feature(SIGNUP, "Sign-up", "Stops new accounts. A code that was already sent can still be used.", "accounts",
            "New sign-ups are paused right now. Please try again later."),
    Feature(SIGNIN, "Sign-in", "Stops new sign-ins. People who are signed in stay signed in; administrators are "
            "not affected. Whoever loses their session cannot return to a running exam.", "accounts",
            "Sign-in is paused right now. Please try again later."),
    Feature(CODE_RUNS, "Code runs", "Stops every program run in the workspace. Runs inside an exam are not affected.",
            "code", "Running code is paused right now. Please try again later."),
    *_languages(),
    Feature(SQL, "SQL playground", "Stops SQL queries in the workspace. Exams are not affected.", "code",
            "The SQL playground is paused right now. Please try again later."),
    Feature(MONGO, "MongoDB playground", "Stops MongoDB queries in the workspace. Exams are not affected.", "code",
            "The MongoDB playground is paused right now. Please try again later."),
    Feature(ASSISTANT, "AI assistant", "Stops every request to the coding assistant.", "assistant",
            "The AI assistant is paused right now. Please try again later."),
    Feature(EXAM_CREATE, "Create exams", "Stops new exam rooms. Existing rooms keep working.", "exams",
            "Creating exams is paused right now. Please try again later."),
    Feature(EXAM_JOIN, "Join exams", "Stops new participants. People already in an exam can reconnect and finish.",
            "exams", "Joining exams is paused right now. Please try again later."),
    Feature(MEETING_CREATE, "Create meetings", "Stops new meetings. Open meetings keep working.", "meetings",
            "Creating meetings is paused right now. Please try again later."),
    Feature(MEETING_JOIN, "Join meetings", "Stops new participants. People already in a meeting can reconnect.",
            "meetings", "Joining meetings is paused right now. Please try again later."),
)
BY_KEY: Mapping[str, Feature] = MappingProxyType({feature.key: feature for feature in FEATURES})

#: ``details.feature`` of a call refused by maintenance mode, and its default message.
MAINTENANCE = "maintenance"
MAINTENANCE_MESSAGE = "CodeLeaf is down for maintenance. Please come back in a little while."
