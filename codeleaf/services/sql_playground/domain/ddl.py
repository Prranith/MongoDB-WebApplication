"""SQL generated from validated specs. Every identifier is quoted; no client text is spliced in raw."""

from __future__ import annotations

from codeleaf.services.sql_playground.domain.identifiers import quote_identifier as q
from codeleaf.services.sql_playground.domain.tables import ColumnSpec, ForeignKeySpec, IndexSpec, TableSpec


def create_table(spec: TableSpec) -> str:
    parts = [_column(column) for column in spec.columns]
    key = sorted((c for c in spec.columns if c.pk), key=lambda c: c.pk)
    if key:
        parts.append(f"PRIMARY KEY ({', '.join(q(c.name) for c in key)})")
    parts.extend(_foreign_key(fk) for fk in spec.foreign_keys)
    return f"CREATE TABLE {q(spec.name)} ({', '.join(parts)})"


def create_index(table: str, index: IndexSpec) -> str:
    unique = "UNIQUE " if index.unique else ""
    return f"CREATE {unique}INDEX {q(index.name)} ON {q(table)} ({', '.join(q(c) for c in index.columns)})"


def insert_rows(spec: TableSpec) -> str:
    names = ", ".join(q(c.name) for c in spec.columns)
    return f"INSERT INTO {q(spec.name)} ({names}) VALUES ({', '.join('?' for _ in spec.columns)})"


def create_alias_view(alias: str, table: str) -> str:
    return f"CREATE TEMP VIEW {q(alias)} AS SELECT * FROM {q(table)}"


def _column(column: ColumnSpec) -> str:
    text = q(column.name) + (f" {column.type}" if column.type else "")
    if column.notnull:
        text += " NOT NULL"
    if column.default is not None:
        text += f" DEFAULT {column.default}"
    return text


def _foreign_key(fk: ForeignKeySpec) -> str:
    target = f"{q(fk.table)}" + (f" ({', '.join(q(c) for c in fk.references)})" if fk.references else "")
    return (f"FOREIGN KEY ({', '.join(q(c) for c in fk.columns)}) REFERENCES {target} "
            f"ON DELETE {fk.on_delete} ON UPDATE {fk.on_update}")
