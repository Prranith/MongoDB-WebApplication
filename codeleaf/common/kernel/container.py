"""A small dependency-injection container keyed by interface type.

Services *provide* implementations of contract interfaces and *resolve* the
interfaces they depend on. Nobody constructs another service's classes
directly, which is what lets a service be swapped or removed.

``provide`` binds an instance; ``provide_factory`` binds a zero-argument
factory that is called once, lazily, on first resolve (a singleton).
"""

from __future__ import annotations

import threading
from typing import Any, Callable, TypeVar, cast

T = TypeVar("T")


class MissingDependency(LookupError):
    """Raised when an interface is resolved that no enabled service provides."""


class Container:
    def __init__(self) -> None:
        self._instances: dict[type, Any] = {}
        self._factories: dict[type, Callable[[], Any]] = {}
        self._lock = threading.RLock()

    def provide(self, interface: type[T], instance: T, *, replace: bool = False) -> None:
        with self._lock:
            self._check_free(interface, replace)
            self._factories.pop(interface, None)
            self._instances[interface] = instance

    def provide_factory(self, interface: type[T], factory: Callable[[], T], *, replace: bool = False) -> None:
        with self._lock:
            self._check_free(interface, replace)
            self._instances.pop(interface, None)
            self._factories[interface] = factory

    def resolve(self, interface: type[T]) -> T:
        with self._lock:
            if interface in self._instances:
                return cast(T, self._instances[interface])
            factory = self._factories.pop(interface, None)
            if factory is None:
                raise MissingDependency(f"No enabled service provides {interface.__name__}")
            instance = factory()
            self._instances[interface] = instance
            return cast(T, instance)

    def resolve_optional(self, interface: type[T]) -> T | None:
        return self.resolve(interface) if self.has(interface) else None

    def lazy(self, interface: type[T]) -> Callable[[], T | None]:
        """A getter for an optional collaborator, resolved on each call.

        Inject this instead of the collaborator itself when it is optional:
        the provider may register after you, or not be enabled at all.
        """
        return lambda: self.resolve_optional(interface)

    def has(self, interface: type) -> bool:
        with self._lock:
            return interface in self._instances or interface in self._factories

    def _check_free(self, interface: type, replace: bool) -> None:
        if not replace and (interface in self._instances or interface in self._factories):
            raise ValueError(f"{interface.__name__} is already provided")
