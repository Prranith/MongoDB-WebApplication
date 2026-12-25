"""Language-specific merging of a student's function with a question's driver program.

Implements :class:`~codeleaf.services.grading.application.ports.DriverMerger`.
"""

from __future__ import annotations

import re

_JAVA_IMPORT = re.compile(r"^\s*import\s+(?:static\s+)?[\w.*]+\s*;")
_JAVA_PUBLIC_TYPE = re.compile(r"\bpublic\s+(?=(?:(?:abstract|final)\s+)*(?:class|interface|enum)\s+\w+)")
_JAVA_TYPE_NAME = re.compile(r"\b(?:class|interface|enum)\s+(\w+)")


class AppendDriverMerger:
    """Python, C, C++, JavaScript: the driver (with ``main``) follows the student's code."""

    def merge(self, code: str, driver_code: str) -> str:
        if not driver_code:
            return code
        return f"{code}\n\n{driver_code}"


class JavaDriverMerger:
    """Java needs one compilation unit with imports first and one public class.

    * imports from both sources are hoisted, de-duplicated, student's first;
    * the student's types lose ``public`` so the driver's public class owns
      the file;
    * if the student's first type has the same name as a driver type, the
      student's type (and its constructors) is renamed ``UserSolution``
      (``UserSolution2``, ... if that is taken too).
    """

    def merge(self, code: str, driver_code: str) -> str:
        if not driver_code:
            return code
        user_imports, user_body = _split_imports(code)
        driver_imports, driver_body = _split_imports(driver_code)
        imports = user_imports + [stmt for stmt in driver_imports if stmt not in user_imports]

        user_body = _JAVA_PUBLIC_TYPE.sub("", user_body)
        user_body = _rename_clashing_type(user_body, set(_JAVA_TYPE_NAME.findall(driver_body)))

        parts = ["\n".join(imports)] if imports else []
        parts += [part for part in (user_body, driver_body) if part]
        return "\n\n".join(parts)


def _split_imports(source: str) -> tuple[list[str], str]:
    imports: list[str] = []
    body: list[str] = []
    for line in source.splitlines():
        if _JAVA_IMPORT.match(line):
            statement = line.strip()
            if statement not in imports:
                imports.append(statement)
        else:
            body.append(line)
    return imports, "\n".join(body).strip("\n")


def _rename_clashing_type(user_body: str, driver_types: set[str]) -> str:
    match = _JAVA_TYPE_NAME.search(user_body)
    if match is None or match.group(1) not in driver_types:
        return user_body
    old = match.group(1)
    new = "UserSolution"
    suffix = 2
    while new in driver_types:
        new = f"UserSolution{suffix}"
        suffix += 1
    renamed = re.sub(r"\b(class|interface|enum)\s+" + re.escape(old) + r"\b", r"\1 " + new, user_body)
    # Constructors and ``new Old(`` calls.
    return re.sub(r"\b(public|private|protected)?\s*\b" + re.escape(old) + r"\s*\(",
                  lambda m: (m.group(1) or "") + " " + new + "(", renamed)
