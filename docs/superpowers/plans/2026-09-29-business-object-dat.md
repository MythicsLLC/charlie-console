# Business-object .dat — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Generate, store, and download one checksummed `.dat` per business object from its validated components.

**Architecture:** A pure builder in `charlie/services/dat.py` (order, layout, checksum) fed by the journey data; a `DatFile` model; three routes in a new `charlie/routers/dat.py`; the BO screen's Create DAT card wired to them.

**Tech Stack:** FastAPI, SQLAlchemy, Alembic, React + TanStack Query, Playwright.

**Spec:** `docs/superpowers/specs/2026-09-29-business-object-dat-design.md`

## Global Constraints

- File name `<BO name without spaces>.dat`; UTF-8; `\n`; one blank line between component blocks.
- Order: parents before children, then catalog `position`.
- Blocked: any **mandatory** component of the BO **in this workspace** not validated, or none validated.
- A stored file is never rebuilt; download returns its bytes; `ETag` = sha256.
- Commit only on `dev`; `git status -sb` before each commit; push after each task completes.

## Review Focus

1. A component whose parent is not in the workspace → still included, ordered by position (Task 1 test `test_a_parent_outside_the_file_does_not_break_ordering`).
2. A value containing `|`, `\`, a newline → escaped exactly as the per-component preview does (Task 1 `test_values_are_escaped_like_the_preview`).
3. A component re-transformed *after* generating → out of date (Task 2 `test_retransforming_makes_the_file_out_of_date`).
4. Generating twice → two rows, newest returned; downloading the older id still gives its own bytes (Task 2 `test_each_generate_is_kept`).
5. A workbook with zero rows for a validated component → included with 0 records, not an error (Task 1 `test_a_component_with_no_rows_keeps_its_metadata`).

---

### Task 1: The builder (`charlie/services/dat.py`)

**Interfaces — Produces:** `Part(component_id: int, name: str, parent_id: int | None, position: int, headers: list[str], rows: list[list[str]])`; `build(parts: list[Part]) -> Built`; `Built(text: str, data: bytes, sha256: str, records: int, order: list[Part])`; `ordered(parts) -> list[Part]`.

- [ ] Tests in `tests/test_dat.py`: parent-before-child regardless of position; siblings by position; parent outside the file; layout with blank line; escaping; empty component; sha256 of `data`; records = total rows.
- [ ] Run → ImportError. Implement. Run → pass. Commit `feat(api): business-object .dat builder`.

### Task 2: Model, migration, routes

**Files:** `charlie/models/journey.py` (`DatFile`), `migrations/app/versions/a0007_dat_files.py`, `charlie/routers/dat.py`, `charlie/schemas/journey.py` (`DatFileOut`), `charlie/main.py` (router), tests `tests/test_dat_api.py`.

- [ ] Tests: generate → 201 and download byte-identical with matching sha256/ETag; mandatory gate 409 naming components; none validated 409; optional unvalidated skipped and named; retransform → outOfDate with component name; each generate kept; non-member analyst 404; audit row `generate dat`.
- [ ] Run → fail. Implement. Full suite + ruff + mypy. Commit `feat(api): generate and keep business-object .dat files`; push.

### Task 3: Web + E2E

**Files:** `apps/web/src/api/journey.ts` (`DatFile`, `useLatestDat`, `useGenerateDat`), `apps/web/src/features/journey/BoScreen.tsx`, `e2e/tests/phase4.spec.ts` (new test).

- [ ] E2E: workspace with only PersonName, validated through the API (Phase 3 helpers); Generate HDL; card shows `PersonName` count and file name; Download HDL file saves bytes whose sha256 matches the API's.
- [ ] Run → fail. Implement. All web checks + local E2E. Commit `feat(web): generate and download the business-object .dat`; push.
