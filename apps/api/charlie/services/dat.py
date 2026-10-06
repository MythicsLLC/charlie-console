"""The business-object .dat (plan §5.1 step 1): every validated component of
one business object in a single HCM Data Loader file.

HDL loads a file top to bottom, so a component comes after its parent; among
siblings, the catalog's position decides. Each component is its METADATA line
and MERGE lines (charlie.services.transform.dat_lines, as the per-component
preview shows them), with one blank line between components.
"""

import hashlib
from dataclasses import dataclass

from charlie.services.transform import DatShape, dat_lines


@dataclass(frozen=True)
class Part:
    component_id: int
    name: str
    parent_id: int | None
    position: int
    headers: list[str]
    rows: list[list[str]]
    # None keeps HDL's defaults: the component's name, and MERGE.
    shape: DatShape | None = None


@dataclass(frozen=True)
class Built:
    text: str
    data: bytes
    sha256: str
    records: int
    order: list[Part]


def ordered(parts: list[Part]) -> list[Part]:
    """Parents before children; siblings by position, then id."""
    present = {p.component_id for p in parts}
    children: dict[int | None, list[Part]] = {}
    for p in parts:
        parent = p.parent_id if p.parent_id in present else None
        children.setdefault(parent, []).append(p)
    for group in children.values():
        group.sort(key=lambda p: (p.position, p.component_id))

    out: list[Part] = []
    seen: set[int] = set()

    def visit(p: Part) -> None:
        if p.component_id in seen:
            return
        seen.add(p.component_id)
        out.append(p)
        for child in children.get(p.component_id, []):
            visit(child)

    for root in children.get(None, []):
        visit(root)
    # A catalog cycle has no root; keep its components rather than drop them.
    for p in sorted(parts, key=lambda p: (p.position, p.component_id)):
        visit(p)
    return out


def build(parts: list[Part]) -> Built:
    order = ordered(parts)
    blocks = ["\n".join(dat_lines(p.name, p.headers, p.rows, p.shape)) + "\n" for p in order]
    text = "\n".join(blocks)
    data = text.encode("utf-8")
    return Built(
        text=text,
        data=data,
        sha256=hashlib.sha256(data).hexdigest(),
        records=sum(len(p.rows) for p in order),
        order=order,
    )
