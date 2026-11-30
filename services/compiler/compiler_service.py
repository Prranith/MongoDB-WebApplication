import os
import re
import sys
import time
from pathlib import Path

import requests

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

    # ── Execution chain: Vercel sandbox -> Piston -> Paiza ─────────────────

    @classmethod
    def run_piston_code(cls, language: str, code: str, stdin: str = "", filename: str = "", strict_java_filename: bool = False):
        """Execute one program run.

        The historical name is kept because routes, the queue worker and the
        exam services call it. Execution happens in the Vercel function first;
        Piston and then Paiza are used only when the built-in runtime cannot
        run the program.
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

        # Vercel ends a request at 60 s; everything below, including the
        # external fallback, must finish before this deadline.
        request_deadline = time.monotonic() + float(os.getenv("CODE_REQUEST_BUDGET_SECONDS", "55"))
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

        log.info("code_execution_fallback", language=language, reason=fallback_reason, cases=len(stdins))
        current = progress.current()
        fallback_floor = max(40.0, current.percent if current else 0.0)
        progress.report(fallback_floor, _fallback_label(label, fallback_reason), fallback_reason, "fallback")
        if os.getenv("CODELEAF_REMOTE_FALLBACK", "1").strip().lower() in {"0", "false", "off", "no"}:
            remote = [None] * len(stdins)
        else:
            remote = cls._run_remote_batch(language, source, stdins, filename, strict_java_filename, request_deadline, fallback_floor)

        results = []
        for index, item in enumerate(remote):
            if item is not None:
                results.append(item)
            elif sandbox_results and index < len(sandbox_results) and sandbox_results[index]:
                results.append(sandbox_results[index])
            else:
                results.append(cls._result(
                    stderr=(
                        f"This program could not be run: {fallback_reason}, and the external execution "
                        "services (Piston, Paiza) are unavailable right now. Please try again shortly."
                    ),
                    code=1,
                    engine="unavailable",
                ))
        engines = sorted({r.get("engine") for r in results if r.get("engine")})
        names = {"piston": "Piston", "paiza": "Paiza", sandbox.ENGINE: "CodeLeaf built-in runtime", "unavailable": "no engine available"}
        progress.report(
            100,
            "Execution finished" if "unavailable" not in engines else "Execution could not be completed",
            f"{', '.join(names.get(e, e) for e in engines)} · {_elapsed(batch_started)}",
            "done" if "unavailable" not in engines else "error",
        )
        return results

    @classmethod
    def _run_remote_batch(cls, language, code, stdins, filename, strict_java_filename, deadline=None, floor=40.0) -> list:
        from services.compiler import progress

        total = len(stdins)
        span = 95.0 - floor

        def one(stdin):
            result = cls.run_piston_api(language, code, stdin, filename, strict_java_filename, deadline=deadline)
            if result is not None:
                result.setdefault("engine", "piston")
                return result
            result = cls._paiza(language, code, stdin, filename, strict_java_filename, deadline=deadline)
            if result is not None:
                result.setdefault("engine", "paiza")
            return result

        providers = " / ".join(name.capitalize() for name in ("piston", "paiza") if cls._provider_available(name)) or "the external service"
        progress.report(floor + 2, f"Sending {_case_text(0, total, plural=True)} to {providers}", "waiting for the external service", "remote")
        from concurrent.futures import ThreadPoolExecutor, as_completed

        results = [None] * total
        done = 0
        # Progress is reported from this thread as each case completes, so it
        # reaches the request's stream even though cases run in parallel.
        with ThreadPoolExecutor(max_workers=min(total, 4)) as pool:
            futures = {pool.submit(one, stdin): index for index, stdin in enumerate(stdins)}
            for future in as_completed(futures):
                index = futures[future]
                results[index] = future.result()
                done += 1
                engine = (results[index] or {}).get("engine", "")
                progress.report(
                    floor + span * done / total,
                    f"External service finished {done}/{total} case{'s' if total != 1 else ''}",
                    {"piston": "Piston", "paiza": "Paiza"}.get(engine, "service unavailable"),
                    "remote",
                )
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

    # ── External providers ────────────────────────────────────────────────

    @staticmethod
    def _provider_available(name: str) -> bool:
        return time.monotonic() >= _PROVIDER_COOLDOWN.get(name, 0.0)

    @staticmethod
    def _time_left(deadline, cap: float) -> float:
        if deadline is None:
            return cap
        return min(cap, deadline - time.monotonic())

    @staticmethod
    def _provider_failed(name: str, seconds: float = 60.0) -> None:
        # Skip a provider that is down or rate-limiting for a short while, so
        # each remaining test case does not wait for the same timeout again.
        _PROVIDER_COOLDOWN[name] = time.monotonic() + seconds

    @classmethod
    def run_piston_api(
        cls,
        language: str,
        code: str,
        stdin: str = "",
        filename: str = "",
        strict_java_filename: bool = False,
        deadline=None,
    ):
        lang_map = {"python": "python", "cpp": "cpp", "c": "c", "java": "java"}
        piston_language = lang_map.get(str(language or "").strip().lower())
        if not piston_language:
            return cls._result(stderr=f"Unsupported language: {language}", code=1)

        validation_error = cls._validate_java_filename(code, filename, strict_java_filename)
        if validation_error:
            return validation_error
        if not cls._provider_available("piston"):
            return None
        piston_timeout = cls._time_left(deadline, 8.0)
        if piston_timeout < 2.0:
            return None

        if piston_language == "java":
            entry_class = cls._java_entry_class(code, filename)
            if not entry_class:
                return cls._result(stderr="No Java class declaration was found in the submitted source.", code=1)
            if entry_class == "Main":
                files = [{"name": "Main.java", "content": code}]
            else:
                files = [
                    {"name": "Main.java", "content": cls._java_launcher_source(code, entry_class)},
                    {"name": f"{entry_class}.java", "content": code},
                ]
        else:
            source_filename = {"python": "main.py", "cpp": "main.cpp", "c": "main.c"}[piston_language]
            files = [{"name": source_filename, "content": str(code or "")}]

        url = os.getenv("PISTON_API_URL", "https://emkc.org/api/v2/piston/execute")
        headers = {}
        if os.getenv("PISTON_API_KEY"):
            headers["Authorization"] = os.getenv("PISTON_API_KEY")
        try:
            response = requests.post(
                url,
                json={
                    "language": piston_language,
                    "version": "*",
                    "files": files,
                    "stdin": str(stdin or ""),
                },
                headers=headers or None,
                timeout=piston_timeout,
            )
            if response.status_code != 200:
                log.warning(
                    "piston_execution_unavailable",
                    language=piston_language,
                    status_code=response.status_code,
                )
                if response.status_code in {401, 403, 429} or response.status_code >= 500:
                    cls._provider_failed("piston")
                return None
            result = response.json()
        except (requests.RequestException, ValueError) as exc:
            log.warning(
                "piston_execution_unavailable",
                language=piston_language,
                error_type=type(exc).__name__,
            )
            cls._provider_failed("piston", 30.0)
            return None

        if not isinstance(result, dict) or "run" not in result:
            log.warning("piston_execution_invalid_response", language=piston_language)
            return None
        compile_result = result.get("compile") or {}
        run_result = result.get("run") or {}
        if not isinstance(compile_result, dict) or not isinstance(run_result, dict):
            return None
        if compile_result and compile_result.get("code", 0) != 0:
            stderr = compile_result.get("stderr") or compile_result.get("output") or ""
            return cls._result(stderr=stderr, code=compile_result.get("code", 1), engine="piston")

        stdout = run_result.get("stdout") or ""
        stderr = run_result.get("stderr") or ""
        return cls._result(stdout=stdout, stderr=stderr, code=run_result.get("code", 0), engine="piston")

    @classmethod
    def run_paiza_api(
        cls,
        language: str,
        code: str,
        stdin: str = "",
        filename: str = "",
        strict_java_filename: bool = False,
    ):
        result = cls._paiza(language, code, stdin, filename, strict_java_filename)
        if result is None:
            return cls._result(stderr="External execution services failed: Paiza is unavailable.", code=1)
        return result

    @classmethod
    def _paiza(
        cls,
        language: str,
        code: str,
        stdin: str = "",
        filename: str = "",
        strict_java_filename: bool = False,
        deadline=None,
    ):
        """Run on Paiza; return None when the service itself is unavailable."""
        lang_map = {"python": "python3", "cpp": "cpp", "c": "c", "java": "java"}
        paiza_language = lang_map.get(str(language or "").strip().lower())
        if not paiza_language:
            return cls._result(stderr=f"Unsupported language: {language}", code=1)

        validation_error = cls._validate_java_filename(code, filename, strict_java_filename)
        if validation_error:
            return validation_error
        if not cls._provider_available("paiza"):
            return None
        if cls._time_left(deadline, 8.0) < 3.0:
            return None
        source = str(code or "")
        if paiza_language == "java":
            entry_class = cls._java_entry_class(source, filename)
            if not entry_class:
                return cls._result(stderr="No Java class declaration was found in the submitted source.", code=1)
            source = cls._java_launcher_source(source, entry_class)

        try:
            create_response = requests.post(
                "https://api.paiza.io/runners/create",
                json={
                    "source_code": source,
                    "language": paiza_language,
                    "input": str(stdin or ""),
                    "api_key": "guest",
                },
                timeout=max(1.0, cls._time_left(deadline, 8.0)),
            )
            if create_response.status_code != 200:
                log.warning("paiza_execution_unavailable", status_code=create_response.status_code)
                cls._provider_failed("paiza")
                return None
            create_result = create_response.json()
        except (requests.RequestException, ValueError) as exc:
            log.warning("paiza_execution_unavailable", error_type=type(exc).__name__)
            cls._provider_failed("paiza", 30.0)
            return None

        run_id = create_result.get("id") if isinstance(create_result, dict) else None
        if not run_id:
            return None

        details_url = "https://api.paiza.io/runners/get_details"
        for attempt in range(10):
            if attempt:
                time.sleep(1)
            wait = cls._time_left(deadline, 8.0)
            if wait < 1.0:
                break
            try:
                details_response = requests.get(
                    details_url,
                    params={"id": run_id, "api_key": "guest"},
                    timeout=wait,
                )
                if details_response.status_code != 200:
                    continue
                details = details_response.json()
            except (requests.RequestException, ValueError):
                continue

            if not isinstance(details, dict):
                continue
            status = details.get("status")
            if status == "running":
                continue
            if status != "completed":
                return None

            stderr = details.get("build_stderr") or ""
            runtime_stderr = details.get("stderr") or ""
            if runtime_stderr:
                stderr = f"{stderr}\n{runtime_stderr}" if stderr else runtime_stderr
            exit_code = details.get("exit_code")
            try:
                exit_code = int(exit_code) if exit_code is not None else 0
            except (ValueError, TypeError):
                exit_code = 1
            if details.get("build_result") == "failure" and exit_code == 0:
                exit_code = 1
            return cls._result(stdout=details.get("stdout") or "", stderr=stderr, code=exit_code, engine="paiza")

        return cls._result(
            stderr="Program compilation or execution timed out while waiting for Paiza.",
            code=1,
            engine="paiza",
        )


_PROVIDER_COOLDOWN: dict = {}
_LANGUAGE_LABELS = {"python": "Python", "c": "C", "cpp": "C++", "java": "Java", "javascript": "JavaScript", "js": "JavaScript"}


def _case_text(index: int, total: int, plural: bool = False) -> str:
    if plural:
        return f"{total} test case{'s' if total != 1 else ''}"
    return "the program" if total == 1 else f"test case {index + 1}/{total}"


def _fallback_label(language_label: str, reason: str) -> str:
    text = str(reason or "").lower()
    if "still being prepared" in text:
        return f"{language_label} compiler is warming up on this server — using the external service for this run"
    if "not available in the built-in runtime" in text or "does not provide" in text or "does not support" in text or "does not ship" in text:
        return f"This program needs a feature the built-in {language_label} runtime lacks — using the external service"
    if "unavailable" in text or "error" in text:
        return f"Built-in {language_label} runtime unavailable — using the external service"
    return "Switching to the external execution service"


def _elapsed(started: float) -> str:
    seconds = time.monotonic() - started
    return f"{seconds * 1000:.0f} ms" if seconds < 1 else f"{seconds:.1f} s"
