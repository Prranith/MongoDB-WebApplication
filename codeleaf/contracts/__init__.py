"""The published language between services.

Each module here holds the interfaces (``typing.Protocol``), data-transfer
objects (frozen dataclasses) and errors one service offers to others, plus
``events`` — the catalogue of domain events.

Rules:

* Contracts are framework-free: no FastAPI, no pymongo, no service imports.
* A service may import any contract; it must never import another service.
* Changing a contract is an API change between services: keep it additive.
"""
