"""Install a seccomp filter, then exec the given command (Linux x86-64/arm64).

Usage: python -I -S seccomp_exec.py <command> [args...]

Runs as a fresh single-threaded process, so it is safe to call prctl before
exec. The filter is inherited by the command and everything it starts and
cannot be removed. It returns an error (never kills) for:

* creating sockets (no network, no Unix sockets, no io_uring)
* creating processes (clone without CLONE_THREAD, fork, vfork, clone3)
* signalling any process other than itself
* ptrace / reading or writing another process's memory
* kernel-surface syscalls an untrusted program never needs (bpf, perf, keys,
  mount, namespaces, userfaultfd)

Everything else is allowed, so the JVM itself runs normally. If the
architecture is unknown the launcher refuses to run the command.

Standalone: imports only the standard library (it runs under ``python -I -S``).
"""

from __future__ import annotations

import ctypes
import os
import platform
import struct
import sys

PR_SET_NO_NEW_PRIVS = 38
PR_SET_SECCOMP = 22
SECCOMP_MODE_FILTER = 2

RET_ALLOW = 0x7FFF0000
RET_KILL_PROCESS = 0x80000000


def RET_ERRNO(code: int) -> int:
    return 0x00050000 | (code & 0xFFFF)


EPERM, EACCES, ENOSYS = 1, 13, 38
CLONE_THREAD = 0x00010000

ARCHES = {
    # name: (audit arch, syscall numbers)
    "x86_64": (0xC000003E, {
        "socket": 41, "clone": 56, "fork": 57, "vfork": 58, "kill": 62, "ptrace": 101,
        "personality": 135, "mount": 165, "umount2": 166, "tkill": 200, "tgkill": 234,
        "add_key": 248, "request_key": 249, "keyctl": 250, "unshare": 272, "perf_event_open": 298,
        "setns": 308, "process_vm_readv": 310, "process_vm_writev": 311, "bpf": 321,
        "userfaultfd": 323, "pidfd_send_signal": 424, "io_uring_setup": 425, "io_uring_enter": 426,
        "io_uring_register": 427, "pidfd_open": 434, "clone3": 435, "pidfd_getfd": 438,
    }),
    "aarch64": (0xC00000B7, {
        "socket": 198, "clone": 220, "kill": 129, "ptrace": 117, "personality": 92, "mount": 40,
        "umount2": 39, "tkill": 130, "tgkill": 131, "add_key": 217, "request_key": 218, "keyctl": 219,
        "unshare": 97, "perf_event_open": 241, "setns": 268, "process_vm_readv": 270,
        "process_vm_writev": 271, "bpf": 280, "userfaultfd": 282, "pidfd_send_signal": 424,
        "io_uring_setup": 425, "io_uring_enter": 426, "io_uring_register": 427, "pidfd_open": 434,
        "clone3": 435, "pidfd_getfd": 438,
    }),
}

# BPF opcodes
LD_W_ABS = 0x20
JEQ_K = 0x15
JGE_K = 0x35
JSET_K = 0x45
RET_K = 0x06

OFF_NR, OFF_ARCH, OFF_ARG0 = 0, 4, 16


class _Program:
    """Tiny BPF assembler with forward labels."""

    def __init__(self):
        self.code: list = []
        self.labels: dict = {}

    def label(self, name):
        self.labels[name] = len(self.code)

    def ld(self, offset):
        self.code.append((LD_W_ABS, None, None, offset))

    def jump(self, op, k, true_label, false_label):
        self.code.append((op, true_label, false_label, k))

    def ret(self, value):
        self.code.append((RET_K, None, None, value))

    def assemble(self) -> bytes:
        out = b""
        for index, (op, jt, jf, k) in enumerate(self.code):
            out += struct.pack("HBBI", op, self._jump(jt, index), self._jump(jf, index), k & 0xFFFFFFFF)
        return out

    def _jump(self, target, index: int) -> int:
        """BPF jump offsets are relative to the next instruction and fit in a byte."""
        if target is None:
            return 0
        distance = self.labels[target] - index - 1
        if not 0 <= distance <= 255:
            raise ValueError(f"jump to {target} out of range")
        return distance


#: System calls refused with EPERM (those the architecture has).
DENY_EPERM = (
    "fork", "vfork", "ptrace", "personality", "mount", "umount2", "tkill", "add_key",
    "request_key", "keyctl", "unshare", "perf_event_open", "setns", "process_vm_readv",
    "process_vm_writev", "bpf", "userfaultfd", "pidfd_send_signal", "io_uring_setup",
    "io_uring_enter", "io_uring_register", "pidfd_open", "pidfd_getfd",
)


def build_filter(arch_name: str, pid: int) -> bytes:
    """The seccomp program, assembled in four sections that jump to shared verdict labels."""
    audit_arch, nr = ARCHES[arch_name]
    p = _Program()
    _check_architecture(p, arch_name, audit_arch)
    _dispatch_syscalls(p, nr)
    _check_arguments(p, pid)
    _verdicts(p)
    return p.assemble()


def _check_architecture(p: _Program, arch_name: str, audit_arch: int) -> None:
    p.ld(OFF_ARCH)
    p.jump(JEQ_K, audit_arch, "arch_ok", "kill")
    p.label("arch_ok")
    p.ld(OFF_NR)
    if arch_name == "x86_64":
        p.jump(JGE_K, 0x40000000, "eperm", "native")  # x32 ABI
        p.label("native")


def _dispatch_syscalls(p: _Program, nr: dict[str, int]) -> None:
    for name in DENY_EPERM:
        if name in nr:
            p.jump(JEQ_K, nr[name], "eperm", f"after_{name}")
            p.label(f"after_{name}")
    p.jump(JEQ_K, nr["socket"], "eacces", "after_socket")
    p.label("after_socket")
    p.jump(JEQ_K, nr["clone3"], "enosys", "after_clone3")
    p.label("after_clone3")
    p.jump(JEQ_K, nr["clone"], "check_clone", "after_clone")
    p.label("after_clone")
    p.jump(JEQ_K, nr["kill"], "check_self", "after_kill")
    p.label("after_kill")
    p.jump(JEQ_K, nr["tgkill"], "check_self", "allow")


def _check_arguments(p: _Program, pid: int) -> None:
    p.label("check_clone")  # threads only
    p.ld(OFF_ARG0)
    p.jump(JSET_K, CLONE_THREAD, "allow", "eperm")
    p.label("check_self")  # kill(pid|0, sig) / tgkill(pid, tid, sig) on itself only
    p.ld(OFF_ARG0)
    p.jump(JEQ_K, pid, "allow", "check_zero")
    p.label("check_zero")
    p.jump(JEQ_K, 0, "allow", "eperm")


def _verdicts(p: _Program) -> None:
    p.label("allow")
    p.ret(RET_ALLOW)
    p.label("eperm")
    p.ret(RET_ERRNO(EPERM))
    p.label("eacces")
    p.ret(RET_ERRNO(EACCES))
    p.label("enosys")
    p.ret(RET_ERRNO(ENOSYS))
    p.label("kill")
    p.ret(RET_KILL_PROCESS)


def install(pid: int) -> None:
    arch = platform.machine().lower()
    arch = {"amd64": "x86_64", "arm64": "aarch64"}.get(arch, arch)
    if arch not in ARCHES:
        raise OSError(f"seccomp filter not available for {arch}")
    program = build_filter(arch, pid)
    count = len(program) // 8
    buffer = ctypes.create_string_buffer(program)

    class SockFprog(ctypes.Structure):
        _fields_ = [("len", ctypes.c_ushort), ("filter", ctypes.c_void_p)]

    fprog = SockFprog(count, ctypes.cast(buffer, ctypes.c_void_p))
    libc = ctypes.CDLL(None, use_errno=True)
    libc.prctl.argtypes = [ctypes.c_int, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong]
    if libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "PR_SET_NO_NEW_PRIVS failed")
    if libc.prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, ctypes.addressof(fprog), 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "PR_SET_SECCOMP failed")


def main(argv: list[str]) -> None:
    if not argv:
        sys.stderr.write("usage: seccomp_exec.py command [args...]\n")
        sys.exit(2)
    import resource  # Linux only; imported here so the filter builder is importable everywhere

    # Files a program creates are capped; the parent enforces time and memory.
    for limit, value in ((resource.RLIMIT_FSIZE, 16 << 20), (resource.RLIMIT_CORE, 0)):
        try:
            resource.setrlimit(limit, (value, value))
        except (ValueError, OSError):
            pass
    try:
        install(os.getpid())
    except OSError as exc:
        sys.stderr.write(f"CODELEAF_SECCOMP_FAILED {exc}\n")
        sys.exit(97)
    os.execv(argv[0], argv)


if __name__ == "__main__":
    main(sys.argv[1:])
