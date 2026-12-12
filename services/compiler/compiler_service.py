import os
import re
import sys
import time
from pathlib import Path


from utils.logger import bind_component, get_logger

ROOT = Path(__file__).parent.parent.parent
sys.path.insert(0, str(ROOT))
log = bind_component(get_logger(__name__), "compiler_service")

class CompilerService:
    @staticmethod
    def _sanitize_java_code(code: str) -> str:
        # Kept as a compatibility shim for callers that used the old helper.
        # Java source must be executed exactly as submitted; renaming classes
        # breaks constructors, references, and public-class/file-name rules.
        return code

    @staticmethod
    def _java_entry_class(code: str, filename: str = "") -> str:
        """Return the submitted Java class containing ``main``.

        A public top-level type is authoritative because Java requires the
        source filename to match it. A workspace filename is used only when
        the source has no public class declaration.
        """
        # Ignore comments so a commented example such as ``class Main`` does
        # not get selected over the actual submitted class.
        source = re.sub(r"/\*.*?\*/|//[^\n]*", "", code, flags=re.DOTALL)
        # A public Java type always owns the source filename. This takes
        # precedence over generic browser names such as ``main.java``.
        public_declaration = re.search(
            r"\bpublic\s+(?:abstract\s+|final\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)",
            source,
        )
        if public_declaration:
            return public_declaration.group(1)

        stem = Path(str(filename or "")).stem
        if re.fullmatch(r"[A-Za-z_$][A-Za-z0-9_$]*", stem or ""):
            return stem
        declarations = list(re.finditer(
            r"\b(?:public\s+)?(?:abstract\s+|final\s+)?class\s+(\w+)",
            source,
        ))
        if not declarations:
            return ""

        for index, match in enumerate(declarations):
            end = declarations[index + 1].start() if index + 1 < len(declarations) else len(source)
            body = source[match.end():end]
            if re.search(r"\bstatic\s+void\s+main\s*\(", body):
                return match.group(1)
        return declarations[0].group(1)

    @staticmethod
    def _java_launcher_source(code: str, entry_class: str) -> str:
        """Prepare source for providers whose Java runtime launches Main.

        The user's class and its name remain unchanged. Only a package-local
        launcher is added, and a matching public modifier is relaxed when the
        provider compiles the combined source as ``Main.java``.
        """
        if not entry_class or entry_class == "Main":
            return code
        source = re.sub(
            r"\bpublic\s+(?=(?:class|interface|enum)\s+" + re.escape(entry_class) + r"\b)",
            "",
            code,
            count=1,
        )
        launcher = (
            "class Main {\n"
            "    public static void main(String[] args) throws Exception {\n"
            f"        {entry_class}.main(args);\n"
            "    }\n"
            "}\n"
        )
        lines = source.splitlines()
        insert_at = 0
        for index, line in enumerate(lines):
            stripped = line.strip()
            if stripped.startswith("package ") or stripped.startswith("import ") or not stripped:
                insert_at = index + 1
                continue
            break
        lines.insert(insert_at, launcher.rstrip("\n"))
        return "\n".join(lines)

    @staticmethod
    def merge_driver_code(language: str, code: str, driver_code: str) -> str:
        if not driver_code:
            return code
        if language != "java":
            return code + "\n\n" + driver_code

        import_re = re.compile(r"^\s*import\s+[\w.\*]+\s*;")

        def split_imports(src):
            imports, body = [], []
            for line in src.splitlines():
                if import_re.match(line):
                    stmt = line.strip()
                    if stmt not in imports:
                        imports.append(stmt)
                else:
                    body.append(line)
            return imports, "\n".join(body).strip("\n")

        user_imports, user_body = split_imports(code)
        driver_imports, driver_body = split_imports(driver_code)
        all_imports = user_imports + [s for s in driver_imports if s not in user_imports]

        user_body = re.sub(r"\bpublic\s+(?=(?:class|interface|enum)\s+\w+)", "", user_body)

        user_cls_m = re.search(r"\b(?:class|interface|enum)\s+(\w+)", user_body)
        driver_classes = set(re.findall(r"\b(?:class|interface|enum)\s+(\w+)", driver_body))
        if user_cls_m:
            user_cls = user_cls_m.group(1)
            if (user_cls == "Main" and "Main" in driver_classes) or (user_cls != "Main" and user_cls in driver_classes):
                new_cls = "UserSolution"
                n = 2
                while new_cls in driver_classes:
                    new_cls = f"UserSolution{n}"
                    n += 1
                user_body = re.sub(r"\b(class|interface|enum)\s+" + re.escape(user_cls) + r"\b", r"\1 " + new_cls, user_body)
                user_body = re.sub(r"\b(public|private|protected)?\s*" + re.escape(user_cls) + r"\s*\(", lambda m: (m.group(1) or "") + " " + new_cls + "(", user_body)

        parts = []
        if all_imports:
            parts.append("\n".join(all_imports))
        if user_body:
            parts.append(user_body)
        if driver_body:
            parts.append(driver_body)
        return "\n\n".join(parts)

    @staticmethod
    def _result(stdout="", stderr="", code=0, engine=""):
        stdout = str(stdout or "")
        stderr = str(stderr or "")
        result = {
            "stdout": stdout,
            "stderr": stderr,
            "code": int(code or 0),
            "output": stdout if stdout else stderr,
        }
        if engine:
            result["engine"] = engine
        return result

    # ── Execution: CodeLeaf built-in runtime (no external services) ───────

    @classmethod
    def run_code(cls, language: str, code: str, stdin: str = "", filename: str = "", strict_java_filename: bool = False):
        """Execute one program run.

        The historical name is kept because routes, the queue worker and the
        exam services call it. Execution happens only in the CodeLeaf
        built-in runtime inside the Vercel function; no external service is used.
        """
        return cls.execute_batch(language, code, [stdin], filename, strict_java_filename)[0]

    @classmethod
    def execute_batch(cls, language: str, code: str, stdins, filename: str = "", strict_java_filename: bool = False) -> list:
        """Run one program against several stdin values; compile only once."""
        language = str(language or "").strip().lower()
        if language == "c++":
            language = "cpp"
        stdins = [str(item or "") for item in (stdins if isinstance(stdins, (list, tuple)) else [stdins])]
        if not stdins:
            return []
        source = str(code or "")

        from services.compiler import progress

        label = _LANGUAGE_LABELS.get(language, language.upper() or "Program")
        total = len(stdins)
        batch_started = time.monotonic()
        progress.report(4, f"Validating {label} program", f"{total} input{'s' if total != 1 else ''}", "validate")

        if language in {"javascript", "js"}:
            from services.compiler.javascript_service import JavaScriptService

            results = []
            for index, stdin in enumerate(stdins):
                progress.report(10 + 85 * index / total, f"Running {_case_text(index, total)} in the JavaScript sandbox", "QuickJS", "run")
                results.append(JavaScriptService.run_code(source, stdin))
            progress.report(100, "Execution finished", f"QuickJS · {_elapsed(batch_started)}", "done")
            return results
        if language not in {"python", "c", "cpp", "java"}:
            return [cls._result(stderr=f"Unsupported language: {language}", code=1) for _ in stdins]

        validation_error = cls._validate_java_filename(source, filename, strict_java_filename) if language == "java" else None
        if validation_error:
            progress.report(100, "Program rejected before execution", validation_error.get("stderr", ""), "error")
            return [dict(validation_error) for _ in stdins]

        from services.compiler import sandbox

        sandbox_results = None
        fallback_reason = ""
        if sandbox.enabled():
            started = time.monotonic()
            try:
                entry_class = cls._java_entry_class(source, filename) if language == "java" else ""
                outcome = sandbox.run(language, source, stdins, entry_class=entry_class)
                if outcome.fallback_reason:
                    fallback_reason = outcome.fallback_reason
                else:
                    progress.report(100, "Execution finished", f"CodeLeaf built-in runtime · {_elapsed(batch_started)}", "done")
                    log.info(
                        "code_execution_completed",
                        engine=sandbox.ENGINE,
                        language=language,
                        cases=len(stdins),
                        duration_ms=int((time.monotonic() - started) * 1000),
                    )
                    return outcome.results
                sandbox_results = outcome.results or None
            except sandbox.SandboxUnavailable as exc:
                fallback_reason = f"built-in runtime unavailable: {exc}"
            except Exception as exc:  # never let a runtime bug fail the request
                fallback_reason = f"built-in runtime error: {type(exc).__name__}"
                log.error("sandbox_execution_failed", language=language, error=str(exc)[:500])
        else:
            fallback_reason = "built-in runtime disabled"

        log.info("code_execution_not_completed", language=language, reason=fallback_reason, cases=len(stdins))
        results = []
        for index in range(len(stdins)):
            if sandbox_results and index < len(sandbox_results) and sandbox_results[index]:
                results.append(sandbox_results[index])
            else:
                results.append(cls._result(stderr=_unavailable_message(label, fallback_reason), code=1, engine="unavailable"))
        progress.report(100, "Execution could not be completed", f"{fallback_reason} · {_elapsed(batch_started)}", "error")
        return results

    @classmethod
    def _validate_java_filename(cls, code: str, filename: str, strict_java_filename: bool):
        if not strict_java_filename:
            return None

        supplied_name = Path(str(filename or "")).name
        if not supplied_name or supplied_name.lower() == ".java" or not supplied_name.lower().endswith(".java"):
            return cls._result(
                stderr="Java playground code must be run from a .java file. Rename the file to match the public class name.",
                code=1,
            )
        file_stem = Path(supplied_name).stem
        if not re.fullmatch(r"[A-Za-z_$][A-Za-z0-9_$]*", file_stem):
            return cls._result(
                stderr=f"Invalid Java filename '{supplied_name}'. Use a valid Java class filename such as Solution.java.",
                code=1,
            )

        source = re.sub(r"/\*.*?\*/|//[^\n]*", "", str(code or ""), flags=re.DOTALL)
        public_declaration = re.search(
            r"\bpublic\s+(?:abstract\s+|final\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)",
            source,
        )
        entry_class = public_declaration.group(1) if public_declaration else cls._java_entry_class(source, "")
        if not entry_class:
            return cls._result(stderr="No Java class declaration was found in the submitted source.", code=1)
        if entry_class != file_stem:
            message = (
                f"Java filename/class mismatch: {entry_class} must be saved as "
                f"{entry_class}.java, or change the class to {file_stem}."
            )
            return cls._result(stderr=message, code=1)
        return None


_LANGUAGE_LABELS = {"python": "Python", "c": "C", "cpp": "C++", "java": "Java", "javascript": "JavaScript", "js": "JavaScript"}


def _case_text(index: int, total: int, plural: bool = False) -> str:
    if plural:
        return f"{total} test case{'s' if total != 1 else ''}"
    return "the program" if total == 1 else f"test case {index + 1}/{total}"


def _unavailable_message(language_label: str, reason: str) -> str:
    text = str(reason or "").lower()
    if "still being prepared" in text:
        return (f"The {language_label} compiler is still starting up on this server. "
                "Please run again in a few seconds.")
    if "not available in the built-in runtime" in text or "does not provide" in text or "does not support" in text or "does not ship" in text:
        return f"This program uses a feature the {language_label} runtime does not support: {reason}"
    return f"This program could not be run: {reason}. Please try again shortly."


def _elapsed(started: float) -> str:
    seconds = time.monotonic() - started
    return f"{seconds * 1000:.0f} ms" if seconds < 1 else f"{seconds:.1f} s"
