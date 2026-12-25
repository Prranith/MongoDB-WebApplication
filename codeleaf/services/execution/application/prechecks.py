"""Pre-execution source checks, one Strategy per language (Strategy + Registry).

``SandboxExecutor`` looks the request's language up in a mapping of
:class:`~codeleaf.services.execution.application.ports.SourcePrecheck` and
rejects the program as a compile error when the check reports a problem. A
new language rule is a new entry here; the executor never changes.
"""

from __future__ import annotations

from collections.abc import Mapping
from types import MappingProxyType

from codeleaf.contracts.execution import ExecutionRequest, Language
from codeleaf.services.execution.application.ports import SourcePrecheck
from codeleaf.services.execution.domain import java_naming


class JavaFilenamePrecheck:
    """Java: a public top-level type must live in a file of the same name.

    Applies only when the caller asked for it (``enforce_filename``).
    """

    def check(self, request: ExecutionRequest) -> str | None:
        if not request.enforce_filename:
            return None
        return java_naming.filename_problem(request.source, request.filename)


DEFAULT_PRECHECKS: Mapping[Language, SourcePrecheck] = MappingProxyType({Language.JAVA: JavaFilenamePrecheck()})
