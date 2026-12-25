"""Runtime health probe: constant programs through each runtime, never user code.

Lets a deployment be verified from outside. Exposes no secrets, runs one
probe at a time (a concurrent request gets ``RateLimited``) and caches each
report briefly. With ``wait`` it first waits for runtimes still being
prepared on this instance.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Any

from codeleaf.common.cache import TTLCache
from codeleaf.common.errors import RateLimited
from codeleaf.contracts.execution import CaseStatus, ExecutionRequest, Language
from codeleaf.services.execution.application.ports import ProbeExecutor, TrustedJavaRunner


@dataclass(frozen=True)
class Probe:
    source: str
    stdin: str
    expected: str


PROBES: dict[Language, Probe] = {
    Language.PYTHON: Probe("print(sum(range(int(input()))))", "10\n", "45"),
    Language.C: Probe('#include <stdio.h>\nint main(void){int n; scanf("%d",&n); printf("%d\\n", n*(n-1)/2); '
                      'return 0;}', "10\n", "45"),
    Language.CPP: Probe("#include <bits/stdc++.h>\nusing namespace std;\nint main(){int n; cin>>n; vector<int> v(n); "
                        "iota(v.begin(), v.end(), 0); cout<<accumulate(v.begin(), v.end(), 0)<<endl;}", "10\n", "45"),
    Language.JAVA: Probe("import java.util.*;\npublic class Main { public static void main(String[] a) { "
                         "Scanner s = new Scanner(System.in); int n = s.nextInt(); int t = 0; "
                         "for (int i = 0; i < n; i++) t += i; System.out.println(t); } }", "10\n", "45"),
    Language.JAVASCRIPT: Probe("const n = Number(readline()); let t = 0; for (let i = 0; i < n; i++) t += i; "
                               "console.log(t);", "10\n", "45"),
}

# Touches restricted APIs on purpose to test the OS-level sandbox, so it runs
# without the bytecode verifier. Constant program; it never does anything destructive.
SECURITY_PROBE = r"""
import java.net.*; import java.nio.file.*;
public class Main { public static void main(String[] a) {
  StringBuilder r = new StringBuilder("env=" + System.getenv().size());
  long ppid = ProcessHandle.current().parent().map(ProcessHandle::pid).orElse(-1L);
  try { Files.readAllBytes(Path.of("/proc/" + ppid + "/environ")); r.append(" parentEnv=READABLE"); }
  catch (Throwable e) { r.append(" parentEnv=blocked"); }
  try (Socket s = new Socket()) { s.connect(new InetSocketAddress("127.0.0.1", 9001), 300); r.append(" network=OPEN"); }
  catch (Throwable e) { r.append(" network=" + verdict(e)); }
  try { new ProcessBuilder("true").start(); r.append(" spawn=ALLOWED"); }
  catch (Throwable e) { r.append(" spawn=" + verdict(e)); }
  System.out.println(r);
}
static String verdict(Throwable e) {
  String m = String.valueOf(e.getMessage()).toLowerCase();
  return (m.contains("permission denied") || m.contains("not permitted"))
      ? "denied" : "error(" + e.getClass().getSimpleName() + ")";
} }
"""

WAIT_ONE_SECONDS = 40.0
WAIT_MANY_SECONDS = 12.0


class HealthService:
    def __init__(self, executor: ProbeExecutor, trusted: TrustedJavaRunner, *, cache: TTLCache,
                 is_linux: bool, monotonic: Callable[[], float] = time.monotonic) -> None:
        self._executor = executor
        self._trusted = trusted
        self._cache = cache
        self._linux = is_linux
        self._now = monotonic
        self._busy = threading.Lock()

    def check(self, languages: Iterable[str] = (), *, wait: bool = False) -> dict[str, Any]:
        wanted = self._select(languages)
        key = (tuple(language.value for language in wanted), wait)
        cached = self._cache.get(key)
        if cached is not None:
            return {**cached, "cached": True}
        if not self._busy.acquire(blocking=False):
            raise RateLimited("Another health check is running", retry_after=5.0)
        try:
            started = self._now()
            if wait:
                self._executor.wait_ready(wanted, WAIT_ONE_SECONDS if len(wanted) == 1 else WAIT_MANY_SECONDS)
            report = {language.value: self._probe(language) for language in wanted}
            body = {
                "status": "ok" if all(item["ok"] for item in report.values()) else "degraded",
                "languages": report,
                "javaSandbox": self._security() if Language.JAVA in wanted else None,
                "totalMs": int((self._now() - started) * 1000),
                "cached": False,
            }
            self._cache.set(key, body)
            return body
        finally:
            self._busy.release()

    def _select(self, languages: Iterable[str]) -> list[Language]:
        available = [language for language in self._executor.languages() if language in PROBES]
        chosen: list[Language] = []
        for raw in languages:
            try:
                language = Language.parse(raw)
            except ValueError:
                continue
            if language in available and language not in chosen:
                chosen.append(language)
        return chosen or available

    def _probe(self, language: Language) -> dict[str, Any]:
        probe = PROBES[language]
        started = self._now()
        result = self._executor.execute(ExecutionRequest(language=language, source=probe.source,
                                                         stdins=(probe.stdin,)), publish=False)[0]
        report: dict[str, Any] = {"ok": result.ok and result.stdout.strip() == probe.expected,
                                  "ms": int((self._now() - started) * 1000), "engine": result.engine}
        if not report["ok"]:
            if result.status in (CaseStatus.UNAVAILABLE, CaseStatus.UNSUPPORTED):
                report["reason"] = f"{result.status.value}: {result.stderr}"[:600]
            else:
                report["reason"] = f"unexpected result ({result.status.value}, exit {result.exit_code})"
                report["stdout"] = result.stdout[:300]
                report["stderr"] = result.stderr[:600]
        return report

    def _security(self) -> dict[str, Any]:
        try:
            result = self._trusted.run_trusted_java(SECURITY_PROBE)
        except Exception as exc:  # noqa: BLE001 - reported, never raised
            return {"ok": False, "reason": f"{type(exc).__name__}"}
        if result is None:
            return {"ok": False, "reason": "no bundled JDK"}
        text = result.stdout.strip()
        isolated = text.startswith("env=0") and all(
            marker in text for marker in ("parentEnv=blocked", "network=denied", "spawn=denied"))
        return {"ok": isolated if self._linux else None, "result": text, "isolation": self._trusted.isolation_mode()}
