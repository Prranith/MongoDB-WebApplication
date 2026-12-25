"""Typed reasons a runtime could not run a program faithfully.

Runners raise these for whole-batch problems; the executor turns each into one
:class:`~codeleaf.contracts.execution.CaseResult` per input, using the
exception's ``status``. Genuine program failures (syntax errors, exceptions,
wrong output, time limits) are never raised: they are ordinary results.
"""

from __future__ import annotations

from enum import Enum
from typing import ClassVar

from codeleaf.contracts.execution import CaseStatus


class UnavailableReason(str, Enum):
    DISABLED = "disabled"                      # execution switched off by configuration
    MISSING_DEPENDENCY = "missing_dependency"  # a Python package (wasmtime, quickjs, ...) is not installed
    MISSING_ASSET = "missing_asset"            # runtime files are not bundled with this deployment
    WARMING_UP = "warming_up"                  # the runtime is still being prepared on this instance
    PREPARE_FAILED = "prepare_failed"          # preparing the runtime failed
    BUSY = "busy"                              # no execution slot became free in time
    CRASHED = "crashed"                        # the runtime process stopped unexpectedly
    INTERNAL = "internal"                      # a bug in the runtime integration


class SandboxError(Exception):
    """Base class: the runtime cannot produce a faithful result for this batch."""

    status: ClassVar[CaseStatus] = CaseStatus.UNAVAILABLE

    def user_message(self, label: str) -> str:
        raise NotImplementedError


class RuntimeUnavailable(SandboxError):
    status = CaseStatus.UNAVAILABLE

    def __init__(self, reason: UnavailableReason, detail: str = "") -> None:
        super().__init__(detail or reason.value)
        self.reason = reason
        self.detail = detail

    def user_message(self, label: str) -> str:
        if self.reason is UnavailableReason.WARMING_UP:
            return f"The {label} runtime is still starting up on this server. Please run again in a few seconds."
        if self.reason is UnavailableReason.DISABLED:
            return "Code execution is turned off on this server."
        if self.reason is UnavailableReason.BUSY:
            return "The code runner is busy right now. Please try again in a moment."
        detail = f" ({self.detail})" if self.detail else ""
        return f"{label} code could not be run right now{detail}. Please try again shortly."


class Unsupported(SandboxError):
    """The program needs something this runtime does not provide."""

    status = CaseStatus.UNSUPPORTED

    def __init__(self, feature: str) -> None:
        super().__init__(feature)
        self.feature = feature

    def user_message(self, label: str) -> str:
        return f"This program uses something the {label} runtime does not support: {self.feature}."


class Restricted(SandboxError):
    """The program uses an API the sandbox forbids (network, files, processes...)."""

    status = CaseStatus.RESTRICTED

    def __init__(self, api: str) -> None:
        super().__init__(api)
        self.api = api

    def user_message(self, label: str) -> str:
        return f"This program uses an API that is not allowed in the sandbox: {self.api}."


class InputTooLarge(SandboxError):
    """The source or input is larger than this runtime accepts."""

    status = CaseStatus.UNSUPPORTED

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message

    def user_message(self, label: str) -> str:
        return self.message
