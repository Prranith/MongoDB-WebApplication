from __future__ import annotations

from typing import Protocol

import pytest

from codeleaf.common.kernel import Container, MissingDependency, ModuleGraphError, ModuleLoader, ServiceModule


class Greeter(Protocol):
    def greet(self) -> str: ...


class Clock(Protocol):
    def now(self) -> int: ...


class Audit(Protocol):
    def log(self) -> None: ...


def _module(name: str, provides=(), requires=(), optional=()) -> ServiceModule:
    cls = type(name.title(), (ServiceModule,), {
        "name": name, "provides": tuple(provides), "requires": tuple(requires), "optional": tuple(optional),
        "register": lambda self, ctx: None,
    })
    return cls()


def test_container_resolves_instances_and_lazy_singleton_factories() -> None:
    container = Container()
    calls = []
    container.provide_factory(Greeter, lambda: calls.append(1) or "hello")

    assert container.resolve(Greeter) == "hello"
    assert container.resolve(Greeter) == "hello"
    assert calls == [1]


def test_container_refuses_double_binding_and_reports_missing() -> None:
    container = Container()
    container.provide(Greeter, "a")

    with pytest.raises(ValueError):
        container.provide(Greeter, "b")
    with pytest.raises(MissingDependency):
        container.resolve(Clock)
    assert container.resolve_optional(Clock) is None
    assert container.lazy(Greeter)() == "a"


def test_loader_orders_providers_before_consumers() -> None:
    consumer = _module("consumer", requires=[Greeter])
    provider = _module("provider", provides=[Greeter])

    ordered = ModuleLoader.order([consumer, provider])

    assert [m.name for m in ordered] == ["provider", "consumer"]


def test_loader_names_the_service_whose_requirement_is_missing() -> None:
    with pytest.raises(ModuleGraphError, match="consumer requires Greeter"):
        ModuleLoader.order([_module("consumer", requires=[Greeter])])


def test_loader_rejects_required_cycles_but_allows_optional_ones() -> None:
    a = _module("a", provides=[Greeter], requires=[Clock])
    b = _module("b", provides=[Clock], requires=[Greeter])
    with pytest.raises(ModuleGraphError, match="cycle"):
        ModuleLoader.order([a, b])

    exam = _module("exam", provides=[Greeter], optional=[Audit])
    proctoring = _module("proctoring", provides=[Audit], requires=[Greeter])
    assert {m.name for m in ModuleLoader.order([exam, proctoring])} == {"exam", "proctoring"}


def test_loader_rejects_two_providers_of_one_interface() -> None:
    with pytest.raises(ModuleGraphError, match="provided by both"):
        ModuleLoader.order([_module("a", provides=[Greeter]), _module("b", provides=[Greeter])])


def test_unknown_service_name_fails_fast() -> None:
    with pytest.raises(ModuleGraphError, match="Unknown service"):
        ModuleLoader().load(["does_not_exist"])
