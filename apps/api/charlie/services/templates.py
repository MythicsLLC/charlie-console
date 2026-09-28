"""Golden templates: an HDL .dat file whose METADATA line lists a component's
attributes. Uploading one sets that component's attributes in the catalog.

    METADATA|Worker|SourceSystemOwner|SourceSystemId|EffectiveStartDate|…
    MERGE|HRC|W1|2024/01/01|…

A file may hold several components (a whole business object), separated by a
blank line; only the block for the component being uploaded to is taken.
"""

import re
from dataclasses import dataclass

from fastapi import HTTPException, status

from charlie.services.workbook import normalize

MAX_TEMPLATE_BYTES = 5 * 1024 * 1024


@dataclass(frozen=True)
class Block:
    component: str
    attributes: list[str]
    records: int


def parse_dat(text: str) -> list[Block]:
    blocks: list[Block] = []
    for chunk in re.split(r"\r?\n\s*\r?\n", text or ""):
        lines = [line.strip() for line in chunk.splitlines() if line.strip()]
        meta = next((line for line in lines if line.upper().startswith("METADATA|")), None)
        if not meta:
            continue
        _, component, *raw = meta.split("|")
        attributes: list[str] = []
        for name in (r.strip() for r in raw):
            if name and name not in attributes:
                attributes.append(name)
        if component.strip() and attributes:
            records = sum(1 for line in lines if line.upper().startswith("MERGE|"))
            blocks.append(Block(component.strip(), attributes, records))
    if not blocks:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "No METADATA line found — this doesn't look like an HDL .dat file.",
        )
    return blocks


def block_for(component: str, blocks: list[Block]) -> Block:
    match = next((b for b in blocks if normalize(b.component) == normalize(component)), None)
    if match is None:
        found = ", ".join(b.component for b in blocks)
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"The file has no METADATA block for {component} (it has: {found}).",
        )
    return match


def guess_type(name: str) -> str:
    """A template only names attributes; infer a type from HDL's naming."""
    if name.endswith("Date"):
        return "DATE"
    if name.endswith(("Amount", "Rate")):
        return "NUMBER"
    return "VARCHAR"
