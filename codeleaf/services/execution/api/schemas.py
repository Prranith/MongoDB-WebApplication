from __future__ import annotations

from typing import Literal

from pydantic import ConfigDict, Field

from codeleaf.common.http.schema import ApiModel

# Character caps reject absurd bodies early; byte limits (256 KB / 64 KB) are
# enforced by the use case with 413 PAYLOAD_TOO_LARGE.
_MAX_SOURCE_CHARS = 256 * 1024
_MAX_STDIN_CHARS = 64 * 1024


class RunIn(ApiModel):
    language: str = Field(min_length=1, max_length=20, examples=["python"])
    source: str = Field(max_length=_MAX_SOURCE_CHARS)
    stdin: str = Field(default="", max_length=_MAX_STDIN_CHARS)
    filename: str = Field(default="", max_length=255, examples=["Main.java"])

    # Whitespace is significant in source code and input.
    model_config = ConfigDict(str_strip_whitespace=False)


class WarmupIn(ApiModel):
    language: str = Field(min_length=1, max_length=20, examples=["python"])


class RunOut(ApiModel):
    language: str
    status: Literal["ok", "runtime_error", "timeout", "compile_error", "restricted", "unsupported", "unavailable",
                    "not_run"]
    stdout: str
    stderr: str
    output: str
    exit_code: int
    duration_ms: int
    engine: str


class JobRef(ApiModel):
    id: str
    state: str
    position: int | None = None


class JobAcceptedOut(ApiModel):
    job: JobRef


class LanguageOut(ApiModel):
    id: str
    label: str
    ready: bool


class LanguageProbeOut(ApiModel):
    ok: bool
    ms: int
    engine: str | None = None
    reason: str | None = None
    stdout: str | None = None
    stderr: str | None = None


class HealthOut(ApiModel):
    status: Literal["ok", "degraded"]
    languages: dict[str, LanguageProbeOut]
    java_sandbox: dict | None = None
    total_ms: int
    cached: bool
