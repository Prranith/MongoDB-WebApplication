"""Feature services. Each sub-package is a pluggable ``ServiceModule``.

Service layout (every service follows it)::

    <service>/
      module.py          Module(ServiceModule): wiring only
      config.py          frozen settings dataclass read from Env
      domain/            entities, value objects, pure rules. No I/O.
      application/       use cases (services) and ports.py (interfaces to I/O)
      infrastructure/    adapters implementing the ports (Mongo, HTTP, ...)
      api/               FastAPI router + request/response schemas
      tests/             the service's own tests

Dependency direction: api -> application -> domain; infrastructure ->
application (implements its ports). Services talk to each other only through
``codeleaf.contracts``.
"""
