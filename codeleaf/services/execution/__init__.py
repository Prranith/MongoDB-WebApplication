"""Execution: sandboxed code runtimes, playground code runs and the runtime health probe.

Every program runs on the server: CPython and Clang compiled to WebAssembly
under wasmtime, Java on a bundled OpenJDK (warm, verified JVMs) or TeaVM, and
JavaScript in QuickJS. Nothing is sent to an external execution service.
"""
