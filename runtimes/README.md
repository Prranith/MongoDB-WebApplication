# Built-in code runtimes

These files let the Vercel function compile and run code itself
(`codeleaf/services/execution/infrastructure/sandbox`). They are loaded at runtime, never served to
browsers, and are bundled through `includeFiles` in `vercel.json`.

| Path | What it is | Source | License |
|---|---|---|---|
| `python/python-3.14.9-wasi_sdk-24.zip` | CPython 3.14.9 built for WASI, plus its standard library | [brettcannon/cpython-wasi-build v3.14.9](https://github.com/brettcannon/cpython-wasi-build/releases/tag/v3.14.9) | PSF License |
| `clang/clang.wasm.gz`, `clang/lld.wasm.gz` | Clang 22.1.8 and wasm-ld compiled to WASI | [`@live-codes/clang-wasm@0.3.0`](https://www.npmjs.com/package/@live-codes/clang-wasm) `assets/bin/` | Apache-2.0 WITH LLVM-exception |
| `clang/sysroot.tar.gz` | wasi-libc, libc++/libc++abi and compiler-rt for `wasm32-wasi` | same package | MIT / Apache-2.0 WITH LLVM-exception |
| `teavm/*` | javac + TeaVM compiled to Wasm GC, its JS loader and class libraries | TeaVM build, checked into this repository | Apache-2.0 (TeaVM), GPLv2+CE (OpenJDK javac) |

SHA-256 of the shipped archives:

```
b1174438d9a67b7ff11e623541b9a0572c024a9e798084b9b021dd9da2da0874  clang/clang.wasm.gz
f842a9b5df3c6d326f0260bfd313c11c2e22bc8b8ae0387deede9a4af55779cd  clang/lld.wasm.gz
195e8083bace1baf86014f134a210db354cd77825988eaac7d262161cf496c4f  clang/sysroot.tar.gz
8de7834105edef8db8a13299e2587cf8945021dd8764f2691d83bbc25129dfa2  python/python-3.14.9-wasi_sdk-24.zip
```

On first use an instance unpacks the Python and sysroot archives into
`/tmp/codeleaf-runtimes` and caches compiled wasmtime modules there.
Optional precompiled modules can be placed in `runtimes/precompiled/`
(named by `codeleaf.services.execution.infrastructure.sandbox.modules.artifact_key`); a module that does not
match the running wasmtime build is ignored and compiled normally.
