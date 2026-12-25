"""Source preparation for the TeaVM Java engine (javac -> WebAssembly GC).

TeaVM's class library has no working console-input classes, no
``System.exit`` and no ``java.util.Formatter``. Instead of rejecting the most
common exam programs, small compatible classes are compiled next to the
submission and identifiers that refer to the missing classes are rewritten
token by token (string literals and comments are never touched, and line
numbers are preserved so diagnostics still point at the user's code).
Anything else the class library lacks is raised as ``Unsupported``.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import ClassVar

from codeleaf.services.execution.domain import java_naming
from codeleaf.services.execution.domain.errors import Unsupported
from codeleaf.services.execution.infrastructure.sandbox.java.shim_sources import SHIMS

LAUNCHER = "CodeLeafLauncher"
# Printed by the launcher on stderr and stripped by the worker. TeaVM's Wasm
# generator crashes on control characters in string constants, so the
# markers are printable; the launcher always writes the real marker last and
# the worker reads the last occurrence, so program output cannot forge it.
EXIT_MARKER = "#<codeleaf:exit>"
UNSUPPORTED_MARKER = "#<codeleaf:unsupported>"

# Class names replaced by CodeLeaf compatibility classes.
_CLASS_REWRITES = {
    "Scanner": "CodeLeafScanner",
    "BufferedReader": "CodeLeafBufferedReader",
    "InputStreamReader": "CodeLeafInputStreamReader",
    "PrintWriter": "CodeLeafPrintWriter",
    "BufferedWriter": "CodeLeafBufferedWriter",
    "OutputStreamWriter": "CodeLeafOutputStreamWriter",
}
_REWRITE_PACKAGES = {("java", "util"), ("java", "io")}
_FORBIDDEN = re.compile(
    r"teavm|\bJSBody\b|\bJSObject\b|\bJSFunctor\b|\bJSExport\b|\bJSByRef\b|@\s*Import\b|\bnative\b",
    re.IGNORECASE,
)
_UNICODE_ESCAPE = re.compile(r"\\u+([0-9a-fA-F]{4})")
_PACKAGE = re.compile(r"^\s*package\s+[\w.]+\s*;", re.MULTILINE)
_COMMENTS = frozenset({"ws", "lcomment", "bcomment"})


@dataclass(frozen=True)
class PreparedJava:
    files: dict = field(default_factory=dict)  # file name -> source
    entry_class: str = ""
    main_file: str = ""


def decode_unicode_escapes(source: str) -> str:
    return _UNICODE_ESCAPE.sub(lambda m: chr(int(m.group(1), 16)), source)


def rewrite(source: str) -> tuple[str, set]:
    """Rewrite compatibility identifiers; return (source, shims used)."""
    return _Rewriter(source).run()


class _Rewriter:
    """Walks the significant (non-comment) tokens and applies the first matching rule.

    Each rule looks at the identifier at ``position`` and returns how many
    significant tokens it consumed, or ``None`` when it does not apply; a
    new compatibility rewrite is one more method listed in :attr:`_RULES`.
    """

    def __init__(self, source: str) -> None:
        self._tokens = list(java_naming.tokens(source))
        self._significant = [i for i, (kind, _) in enumerate(self._tokens) if kind not in _COMMENTS]
        self._text = [value for _, value in self._tokens]
        self.used: set = set()

    def run(self) -> tuple[str, set]:
        position = 0
        while position < len(self._significant):
            kind, _ = self._tokens[self._significant[position]]
            consumed = None
            if kind == "ident":
                consumed = next((n for n in (rule(self, position) for rule in self._RULES) if n is not None), None)
            position += consumed or 1
        return "".join(self._text), self.used

    # -- helpers -----------------------------------------------------------------------------

    def _sig(self, pos: int) -> str | None:
        """The value of the significant token at ``pos`` (``None`` outside the source)."""
        return self._tokens[self._significant[pos]][1] if 0 <= pos < len(self._significant) else None

    def _blank(self, pos: int) -> None:
        # Keep newlines so line numbers in diagnostics stay correct.
        index = self._significant[pos]
        self._text[index] = "\n" * self._text[index].count("\n")

    def _set(self, pos: int, value: str) -> None:
        self._text[self._significant[pos]] = value

    def _not_member(self, pos: int) -> bool:
        return self._sig(pos - 1) != "."

    # -- rules ---------------------------------------------------------------------------------

    def _import(self, pos: int) -> int | None:
        """``import java.util.Scanner;`` is removed (the line is kept); any import is skipped whole."""
        if self._sig(pos) != "import":
            return None
        end = pos
        parts = []
        while end + 1 < len(self._significant) and self._sig(end + 1) != ";":
            end += 1
            parts.append(self._sig(end))
        dotted = "".join(parts)
        for name in _CLASS_REWRITES:
            if dotted in {f"java.util.{name}", f"java.io.{name}"}:
                for k in range(pos, min(end + 2, len(self._significant))):
                    self._blank(k)
                self.used.add(_CLASS_REWRITES[name])
                break
        return end + 2 - pos

    def _qualified_class(self, pos: int) -> int | None:
        """``java.util.Scanner`` / ``java.io.BufferedReader`` written out in full."""
        sig = self._sig
        if not (sig(pos) == "java" and sig(pos + 1) == "." and sig(pos + 3) == "."
                and ("java", sig(pos + 2)) in _REWRITE_PACKAGES and sig(pos + 4) in _CLASS_REWRITES):
            return None
        target = _CLASS_REWRITES[sig(pos + 4)]
        for k in range(pos, pos + 4):
            self._blank(k)
        self._set(pos + 4, target)
        self.used.add(target)
        return 5

    def _simple_class(self, pos: int) -> int | None:
        """``Scanner`` -> ``CodeLeafScanner`` (not ``obj.Scanner``)."""
        value = self._sig(pos)
        if value not in _CLASS_REWRITES or not self._not_member(pos):
            return None
        self._set(pos, _CLASS_REWRITES[value])
        self.used.add(_CLASS_REWRITES[value])
        return 1

    def _system_exit(self, pos: int) -> int | None:
        """``System.exit(`` -> ``CodeLeafSystem.exit(``."""
        sig = self._sig
        if not (sig(pos) == "System" and self._not_member(pos) and sig(pos + 1) == "."
                and sig(pos + 2) == "exit" and sig(pos + 3) == "("):
            return None
        self._set(pos, "CodeLeafSystem")
        self.used.add("CodeLeafSystem")
        return 1

    def _system_printf(self, pos: int) -> int | None:
        """``System.out.printf(`` -> ``CodeLeafFormat.printf(`` (``System.err`` -> ``eprintf``; also ``format``)."""
        sig = self._sig
        member = sig(pos + 2)
        if not (sig(pos) == "System" and self._not_member(pos) and sig(pos + 1) == "." and member in {"out", "err"}
                and sig(pos + 3) == "." and sig(pos + 4) in {"printf", "format"} and sig(pos + 5) == "("):
            return None
        self._set(pos, "CodeLeafFormat")
        self._blank(pos + 1)
        self._set(pos + 2, "")
        self._set(pos + 3, ".")
        self._set(pos + 4, "printf" if member == "out" else "eprintf")
        self.used.add("CodeLeafFormat")
        return 5

    def _string_format(self, pos: int) -> int | None:
        """``String.format(`` -> ``CodeLeafFormat.format(``."""
        sig = self._sig
        if not (sig(pos) == "String" and self._not_member(pos) and sig(pos + 1) == "."
                and sig(pos + 2) == "format" and sig(pos + 3) == "("):
            return None
        self._set(pos, "CodeLeafFormat")
        self.used.add("CodeLeafFormat")
        return 1

    _RULES: ClassVar[tuple[Callable[[_Rewriter, int], int | None], ...]] = (
        _import, _qualified_class, _simple_class, _system_exit, _system_printf, _string_format)


def prepare(source: str, entry_class: str) -> PreparedJava:
    decoded = decode_unicode_escapes(source)
    # Check code tokens only: literals and comments cannot hide an annotation
    # from the scan, and a word inside a string does not trip it.
    code_only = "".join(" " if kind in java_naming.NON_CODE - {"ws"} else value
                        for kind, value in java_naming.tokens(decoded))
    if _FORBIDDEN.search(code_only):
        raise Unsupported("native or TeaVM interop APIs")
    if _PACKAGE.search(decoded):
        raise Unsupported("a Java package declaration")
    if not entry_class:
        raise Unsupported("a program without a runnable Java class")
    if "\\u" in source:
        # javac decodes these before tokenizing; the rewriter does not.
        raise Unsupported("Unicode escape sequences in Java source")
    rewritten, _used = rewrite(source)
    main_file = java_naming.main_file_name(source, f"{entry_class}.java")
    if main_file in {f"{name}.java" for name in SHIMS} or main_file == f"{LAUNCHER}.java":
        raise Unsupported("a class name reserved by the runtime")
    files = {main_file: rewritten}
    # The compatibility classes reference each other, so all are compiled;
    # unused ones add only a few milliseconds.
    for name in sorted(SHIMS):
        files[f"{name}.java"] = SHIMS[name]
    files[f"{LAUNCHER}.java"] = _launcher(entry_class)
    return PreparedJava(files=files, entry_class=entry_class, main_file=main_file)


def _launcher(entry_class: str) -> str:
    return (
        f"public class {LAUNCHER} {{\n"
        "  public static void main(String[] args) {\n"
        "    CodeLeafStdin.reset(args.length > 0 ? args[0] : \"\");\n"
        "    int code = 0;\n"
        "    try {\n"
        f"      {entry_class}.main(new String[0]);\n"
        "    } catch (CodeLeafSystem.Exit exit) {\n"
        "      code = exit.status;\n"
        "    } catch (CodeLeafUnsupported unsupported) {\n"
        f"      System.err.print(\"\\n{_java_escape(UNSUPPORTED_MARKER)}\" + unsupported.feature + \"\\n\");\n"
        "      code = 1;\n"
        "    } catch (Throwable error) {\n"
        "      System.err.println(\"Exception in thread \\\"main\\\" \" + String.valueOf(error));\n"
        "      code = 1;\n"
        "    }\n"
        "    CodeLeafPrintWriter.flushAll();\n"
        f"    System.err.print(\"\\n{_java_escape(EXIT_MARKER)}\" + code + \"\\n\");\n"
        "  }\n"
        "}\n"
    )


def _java_escape(text: str) -> str:
    return "".join(f"\\u{ord(ch):04x}" if ord(ch) < 32 else ch for ch in text)
