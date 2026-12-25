"""What the mongo playground use cases need from the outside world."""

from __future__ import annotations

from typing import Any, Callable, Mapping, Protocol, Sequence, TypeVar

from codeleaf.services.mongo_playground.domain.snippets import Snippet

T = TypeVar("T")


class CollectionReader(Protocol):
    """Read role of a sandbox collection (find, aggregate, counts, distinct)."""

    def find(self, *args: Any, **kwargs: Any) -> Any: ...
    def find_one(self, *args: Any, **kwargs: Any) -> Any: ...
    def aggregate(self, *args: Any, **kwargs: Any) -> Any: ...
    def count_documents(self, *args: Any, **kwargs: Any) -> int: ...
    def estimated_document_count(self, *args: Any, **kwargs: Any) -> int: ...
    def distinct(self, *args: Any, **kwargs: Any) -> list[Any]: ...


class CollectionWriter(Protocol):
    """Write role: inserts, updates, replacements and deletes."""

    def insert_one(self, *args: Any, **kwargs: Any) -> Any: ...
    def insert_many(self, *args: Any, **kwargs: Any) -> Any: ...
    def update_one(self, *args: Any, **kwargs: Any) -> Any: ...
    def update_many(self, *args: Any, **kwargs: Any) -> Any: ...
    def replace_one(self, *args: Any, **kwargs: Any) -> Any: ...
    def delete_one(self, *args: Any, **kwargs: Any) -> Any: ...
    def delete_many(self, *args: Any, **kwargs: Any) -> Any: ...


class CollectionAtomics(Protocol):
    """Atomic find-and-modify role."""

    def find_one_and_update(self, *args: Any, **kwargs: Any) -> Any: ...
    def find_one_and_replace(self, *args: Any, **kwargs: Any) -> Any: ...
    def find_one_and_delete(self, *args: Any, **kwargs: Any) -> Any: ...


class CollectionAdmin(Protocol):
    """Administrative role (dropping the collection)."""

    def drop(self) -> None: ...


class SandboxCollection(CollectionReader, CollectionWriter, CollectionAtomics, CollectionAdmin, Protocol):
    """The subset of the pymongo ``Collection`` API the operations use, composed
    from small role protocols (interface segregation): an operation strategy
    that only writes is typed against ``CollectionWriter``, and so on."""

    name: str


class SandboxDatabase(Protocol):
    #: Exceptions this database raises when it rejects an operation (bad
    #: operator, type mismatch, duplicate key...). They become user-facing
    #: query errors; the use cases never name the driver's exception types.
    query_errors: tuple[type[BaseException], ...]

    def collection(self, name: str) -> SandboxCollection: ...


class SandboxFactory(Protocol):
    def create(self, collections: Mapping[str, Sequence[Mapping[str, Any]]]) -> SandboxDatabase:
        """A fresh, private database holding deep copies of ``collections``."""


class ExecutionTimedOut(Exception):
    """The work did not finish within its wall-clock budget."""


class QueryExecutor(Protocol):
    def submit(self, work: Callable[[], T], *, timeout: float) -> T:
        """Run ``work`` in a bounded concurrency slot within ``timeout`` seconds.

        Raises ``ServiceUnavailable`` when no slot frees up in time and
        :class:`ExecutionTimedOut` when the work overruns.
        """


class SnippetSource(Protocol):
    def load(self) -> list[Snippet]: ...
