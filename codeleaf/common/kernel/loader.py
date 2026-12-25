"""Discovers service modules by name and orders them by their dependencies."""

from __future__ import annotations

import importlib
from collections.abc import Iterable, Sequence

from codeleaf.common.kernel.module import ServiceModule


class ModuleGraphError(RuntimeError):
    """The enabled services cannot be started together."""


class ModuleLoader:
    """Plugin discovery: service ``name`` is the ``Module`` class in
    ``<package>.<name>.module``. The package is a parameter, so the kernel
    knows nothing about which services exist (or where they live)."""

    PACKAGE = "codeleaf.services"

    def __init__(self, package: str | None = None) -> None:
        self._package = package or self.PACKAGE

    def load(self, names: Iterable[str], *, extra: Sequence[ServiceModule] = ()) -> list[ServiceModule]:
        """Instantiate the named services and order them together with ``extra``
        (e.g. a test module providing fake contracts) in one pass."""
        modules = [self._instantiate(name) for name in dict.fromkeys(names)]
        return self.order([*extra, *modules])

    def _instantiate(self, name: str) -> ServiceModule:
        try:
            package = importlib.import_module(f"{self._package}.{name}.module")
        except ModuleNotFoundError as exc:
            raise ModuleGraphError(f"Unknown service {name!r}") from exc
        module_cls = getattr(package, "Module", None)
        if not (isinstance(module_cls, type) and issubclass(module_cls, ServiceModule)):
            raise ModuleGraphError(f"{name}.module must define Module(ServiceModule)")
        return module_cls()

    @staticmethod
    def order(modules: Sequence[ServiceModule]) -> list[ServiceModule]:
        """Topologically sort modules so providers come before consumers."""
        provider_of: dict[type, ServiceModule] = {}
        for module in modules:
            for interface in module.provides:
                if interface in provider_of:
                    raise ModuleGraphError(
                        f"{interface.__name__} is provided by both {provider_of[interface].name} and {module.name}")
                provider_of[interface] = module

        missing = [
            f"{module.name} requires {interface.__name__}"
            for module in modules for interface in module.requires if interface not in provider_of
        ]
        if missing:
            raise ModuleGraphError("Missing services: " + "; ".join(missing))

        # Kahn's algorithm. Required edges are hard constraints and must form a
        # DAG. Optional edges only break ties: a module whose optional
        # collaborators are already placed goes first. Optional collaborators
        # are resolved lazily, so mutual optional use (exam <-> proctoring) is
        # legitimate and never an error.
        placed: list[ServiceModule] = []
        remaining = list(modules)

        def satisfied(module: ServiceModule, interfaces: tuple[type, ...]) -> bool:
            return all(provider_of.get(i) in (None, module) or provider_of[i] in placed for i in interfaces)

        while remaining:
            ready = [m for m in remaining if satisfied(m, m.requires)]
            if not ready:
                names = ", ".join(m.name for m in remaining)
                raise ModuleGraphError(f"Dependency cycle among: {names}")
            preferred = [m for m in ready if satisfied(m, m.optional)]
            chosen = (preferred or ready)[0]
            placed.append(chosen)
            remaining.remove(chosen)
        return placed
