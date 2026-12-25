"""Java source naming rules: the one place that finds a program's classes.

Java requires a public top-level type to live in a file of the same name, and
a runner has to know which class holds ``main``. Declarations are found with
a real tokenizer (comments, strings, char literals and text blocks never
match) and only top-level types count, so ``public class Inner`` nested in
another class is not mistaken for the file's public type.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import PurePath

IDENTIFIER = re.compile(r"[A-Za-z_$][A-Za-z0-9_$]*")
NON_CODE = frozenset({"ws", "lcomment", "bcomment", "textblock", "string", "char"})
_TYPE_KEYWORDS = frozenset({"class", "interface", "enum", "record"})

_TOKEN = re.compile(
    r"""
    (?P<ws>\s+)
  | (?P<lcomment>//[^\n]*)
  | (?P<bcomment>/\*.*?(?:\*/|\Z))
  | (?P<textblock>\"\"\".*?(?:(?<!\\)\"\"\"|\Z))
  | (?P<string>"(?:\\.|[^"\\\n])*"?)
  | (?P<char>'(?:\\.|[^'\\\n])*'?)
  | (?P<ident>[A-Za-z_$][A-Za-z0-9_$]*)
  | (?P<number>\d[\w.]*)
  | (?P<op>.)
    """,
    re.DOTALL | re.VERBOSE,
)


def tokens(source: str) -> Iterator[tuple[str, str]]:
    """Yield ``(kind, text)``; concatenating the texts reproduces ``source``."""
    for match in _TOKEN.finditer(source):
        yield match.lastgroup or "op", match.group()


@dataclass(frozen=True)
class TypeDeclaration:
    name: str
    public: bool
    has_main: bool


def top_level_types(source: str) -> list[TypeDeclaration]:
    """Top-level class/interface/enum/record declarations, in source order."""
    significant = [(kind, text) for kind, text in tokens(source or "") if kind not in NON_CODE]
    found: list[dict] = []
    depth = 0
    modifiers: list[str] = []   # identifiers seen at the current depth since the last boundary
    current: dict | None = None
    for position, (kind, text) in enumerate(significant):
        if kind == "op":
            if text == "{":
                depth += 1
                modifiers = []
            elif text == "}":
                depth = max(0, depth - 1)
                modifiers = []
                if depth == 0:
                    current = None
            elif text in {";", ")"}:
                modifiers = []
            continue
        if kind != "ident":
            continue
        following = significant[position + 1] if position + 1 < len(significant) else ("", "")
        if depth == 0 and text in _TYPE_KEYWORDS and following[0] == "ident":
            current = {"name": following[1], "public": "public" in modifiers, "has_main": False}
            found.append(current)
            modifiers = []
            continue
        if depth == 1 and current is not None and text == "main" and following[1] == "(" \
                and modifiers[-1:] == ["void"] and "static" in modifiers:
            current["has_main"] = True
        modifiers.append(text)
    return [TypeDeclaration(**item) for item in found]


def public_type(source: str) -> str | None:
    return next((decl.name for decl in top_level_types(source) if decl.public), None)


def entry_class(source: str, filename: str = "") -> str:
    """The class to launch: public type, else the type named like the file,
    else the type declaring ``main``, else the first type ("" if none)."""
    declarations = top_level_types(source)
    for decl in declarations:
        if decl.public:
            return decl.name
    stem = PurePath(str(filename or "")).stem
    for decl in declarations:
        if decl.name == stem:
            return decl.name
    for decl in declarations:
        if decl.has_main:
            return decl.name
    return declarations[0].name if declarations else ""


def main_file_name(source: str, filename: str = "") -> str:
    """File name javac must see for this source."""
    return f"{public_type(source) or entry_class(source, filename) or 'Main'}.java"


def filename_problem(source: str, filename: str) -> str | None:
    """Strict playground rule: the file must be ``<EntryClass>.java``. None when fine."""
    supplied = PurePath(str(filename or "")).name
    if not supplied or supplied.lower() == ".java" or not supplied.lower().endswith(".java"):
        return "Java playground code must be run from a .java file. Rename the file to match the public class name."
    stem = PurePath(supplied).stem
    if not IDENTIFIER.fullmatch(stem):
        return f"Invalid Java filename '{supplied}'. Use a valid Java class filename such as Solution.java."
    expected = public_type(source) or entry_class(source, "")
    if not expected:
        return "No Java class declaration was found in the submitted source."
    if expected != stem:
        return (f"Java filename/class mismatch: {expected} must be saved as {expected}.java, "
                f"or change the class to {stem}.")
    return None
