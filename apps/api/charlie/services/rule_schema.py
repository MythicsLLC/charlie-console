"""The SQL schema a validation rule is written against, and checks against it.

Every HDL component becomes a staging table named after the component itself -
`PersonName` - whose columns are named after the attributes the workspace
loads - `PersonNumber` - so the schema a rule author (or Claude) sees is
derived from the same source as the journey: it can't drift. An analyst reads
the same word in the HDL template, in the journey's grid and in the SQL.

HDL spells those names in mixed case, and PostgreSQL folds an unquoted name
to lower case, so a name that is not plain lower case is written quoted:
`SELECT "PersonNumber" FROM "PersonName"`. `sql_name` is the one place that
decides whether a name needs its quotes, and everything that puts a name in
front of an author or into generated SQL goes through it - the rendered DDL,
the built-in common rules, the wildcard's expansion and the schema the console
shows. `verify` holds the other end of that: a rule that names a column in the
wrong case is told which spelling the table has, rather than passing the check
and failing in the run.

A rule written for more than one component cannot name one component's table,
so it names `staging` instead, and a run puts the component's rows there too.
Every schema built here carries that second name for the same rows, which is
what lets one verifier check both kinds of rule and one run execute them side
by side.

A rule may also write `{component}` for whichever table that is, at any level
(`WILDCARD`, filled in by `expand`): the author says "the component's table"
and the schema says which one, so refiling a rule from one component to
another, or widening it, does not mean editing SQL that is already right.

Reference tables stand in for live HCM data a rule may join against. The
well-known ones below are always offered; every report in the Report Library
also brings its own table, shaped by the columns that report returns, so a
rule can read data no built-in table describes.
"""

import re
from collections.abc import Collection
from dataclasses import dataclass, field
from typing import Any

import sqlglot
from sqlglot import exp

from charlie.services import banks, sql_check


@dataclass(frozen=True)
class Column:
    name: str
    type: str  # PostgreSQL type as shown to authors, e.g. varchar(240)
    note: str = ""
    attribute: str = ""  # the HDL attribute it holds; "" for bookkeeping columns
    data_type: str = ""  # one of charlie.services.banks.BANKS, for attribute columns
    required: bool = False
    key: bool = False


@dataclass(frozen=True)
class Table:
    name: str
    description: str
    columns: tuple[Column, ...]
    reference: bool = False

    def column_names(self) -> set[str]:
        return {c.name for c in self.columns}


@dataclass(frozen=True)
class AttrShape:
    """What the schema needs to know about one loaded attribute."""

    name: str
    data_type: str
    required: bool
    key: bool
    # The physical column `charlie.services.registry` gave it. Empty outside a
    # workspace, where there is no table yet and the name is derived here.
    column: str = ""
    # Anything else the DDL should say about it - how many components in a
    # rule's reach load it, where the schema stands for more than one.
    note: str = ""


# Derived from the banks, so the type a rule author sees is the type the
# column in customer_data_rows really has.
TYPE_MAP = {name: bank.sql_type for name, bank in banks.BANKS.items()}

# Exactly the staging table's own columns, in order, so the DDL an author
# reads and the table `charlie.services.staging` creates hold the same set.
LOAD_COLUMNS = (
    Column("line_number", "integer", "1-based line in the HDL file"),
    Column("load_id", "varchar(40)", "identifies one load"),
    Column("unreadable", "jsonb", "{column: the text that would not convert}"),
)

# Every staging table also carries these, filled or not. A descriptive
# flexfield is whatever one customer's instance adds to a component, so no
# catalog can name it ahead of time and no column can be derived from a name
# nobody has seen; fifteen slots are reserved instead, and what lands in each
# is recorded per workspace (`charlie.services.registry`).
#
# They are text whatever the attribute's declared type is: a flexfield is
# carried as the customer wrote it, and a slot cannot be a date for one
# workspace and a number for the next.
FLEX = 15
FLEX_COLUMNS = tuple(
    Column(f"flex{n}", "varchar(240)", "flexfield slot") for n in range(1, FLEX + 1)
)
FLEX_NAMES = tuple(c.name for c in FLEX_COLUMNS)

# The staged rows under a name that does not say which component they are:
# what a rule scoped to a business object, or to the whole catalog, reads. A
# run exposes its component's rows under this name as well as their own
# (`charlie.routers.runs._staging`), so the SQL that was approved is the SQL
# that runs - nothing is rewritten on the way.
PORTABLE = "staging"

# What an author may write where the table holding the rows being validated
# would go: `FROM {component}`. It stands for whichever table that is - the
# component's own `"PersonName"` for a rule written for one component, and
# `staging` for one written for a business object, a module or the catalog -
# and it is filled in as the rule is parsed and as it runs (`expand`).
#
# A table name is the one thing in a rule its author did not choose, and the
# wildcard is what stops it having to be chosen twice: the same query can be
# refiled from one component to another, or widened, without rewriting SQL
# that is otherwise correct, and one query reads the same at every level.
#
# It is also the one thing rewritten on the way to the sandbox, which is why
# there is exactly one function that rewrites it and every path that parses
# or runs a rule goes through it. The library stores what was written; a run
# records what it executed, with the name filled in.
# Spelt once, in the module this one is built on, so the checker, the
# formatter and this all read the same word (`sql_check`).
WILDCARD_NAME = sql_check.WILDCARD_NAME
WILDCARD = sql_check.WILDCARD
_WILDCARD = sql_check.WILDCARD_RE

LIMIT = 63  # PostgreSQL truncates an identifier past this many bytes

# Words that cannot be read back as a bare column reference. A column may
# legally be called "order", but `SELECT order FROM x` is a syntax error, and
# a rule author should never have to know why: `sql_name` quotes them.
_RESERVED_WORDS = """
    all and any array as asc authorization between both case cast check collate column
    constraint create cross current_date current_time current_timestamp current_user
    default deferrable desc distinct do else end except false for foreign from full grant
    group having in initially inner intersect into is join lateral leading left like limit
    localtime localtimestamp natural not null offset on only or order outer overlaps
    placing primary references returning right select session_user similar some symmetric
    table then to trailing true union unique user using variadic verbose when where window
    with
"""
RESERVED = frozenset(_RESERVED_WORDS.split())


class Collision(Exception):
    """A name could not be fitted to a free column. Unreachable in practice:
    it takes a thousand attributes whose names agree for 60 characters."""


# A name PostgreSQL reads back unquoted as itself: lower case throughout, and
# not one of the words above. Anything else is quoted, which is the usual case
# here - HDL spells an attribute `PersonNumber`.
_BARE = re.compile(r"^[a-z_][a-z0-9_]*$")
# What may not stand in an identifier at all. HDL names are alphanumeric, but
# a pod's own flexfield segment arrives named by whoever defined it.
_UNSAFE = re.compile(r"[^A-Za-z0-9_]+")


def sql_name(name: str) -> str:
    """The identifier as a rule has to write it: quoted unless PostgreSQL
    would read it back unquoted as itself.

    `PersonNumber` is not `personnumber` to PostgreSQL, and an unquoted
    reference to it reaches for the second. So every name the console puts in
    front of an author, or writes into SQL of its own, comes through here -
    `"PersonNumber"`, `line_number`, `"order"`.
    """
    return name if _BARE.match(name) and name not in RESERVED else f'"{name}"'


def identifier(name: str, taken: Collection[str]) -> str:
    """The identifier a component or attribute takes, given the names already
    spoken for: its own name, as HDL spells it.

    `PersonName` is the table and `PersonNumber` the column, so the one word
    an analyst already knows is the word in the SQL. Only what cannot stand in
    an identifier is changed - anything but a letter, a digit or an underscore
    becomes an underscore, a leading digit takes one in front, and the name is
    cut to PostgreSQL's 63 bytes.

    `taken` is compared without case, so two attributes whose names differ
    only in case take two columns rather than one table carrying `"Flag"` and
    `"flag"` for a reader to tell apart. Neither is dropped, which is what
    this module did with the one it saw second until a0023.
    """
    base = _UNSAFE.sub("_", (name or "").strip()).strip("_") or "column"
    if base[0].isdigit():
        base = f"_{base}"  # an identifier may not open with a digit
    spoken_for = {held.lower() for held in taken}
    for attempt in range(1, 1000):
        suffix = "" if attempt == 1 else f"_{attempt}"
        candidate = base[: LIMIT - len(suffix)] + suffix
        if candidate and candidate.lower() not in spoken_for:
            return candidate
    raise Collision(f"No free column for {name!r}")


def _ref(name: str, description: str, *columns: tuple[str, str]) -> Table:
    return Table(name, description, tuple(Column(n, t) for n, t in columns), reference=True)


def reference_table(name: str, description: str, columns: tuple[Column, ...]) -> Table:
    """A reference table whose columns are not known ahead of time: what a
    report in the library returned, named after the report."""
    return Table(name, description, columns, reference=True)


# (modules it serves, table); "*" serves every module.
REFERENCE_TABLES: tuple[tuple[frozenset[str], Table], ...] = (
    (
        frozenset({"*"}),
        _ref(
            "ref_lookup",
            "Shared HCM lookup values (lookup_type + lookup_code).",
            ("lookup_type", "varchar(60)"),
            ("lookup_code", "varchar(60)"),
            ("meaning", "varchar(240)"),
            ("enabled_flag", "boolean"),
        ),
    ),
    (
        frozenset({"Core HR", "Absence", "Payroll"}),
        _ref(
            "ref_legislation",
            "Valid legislation (country) codes.",
            ("legislation_code", "varchar(10)"),
            ("name", "varchar(120)"),
            ("active", "boolean"),
        ),
    ),
    (
        frozenset({"Core HR", "Absence", "Payroll"}),
        _ref(
            "hcm_worker",
            "Workers already live in the target pod.",
            ("person_number", "varchar(30)"),
            ("full_name", "varchar(240)"),
            ("hire_date", "date"),
            ("termination_date", "date"),
            ("status", "varchar(30)"),
        ),
    ),
    (
        frozenset({"Core HR", "Payroll"}),
        _ref(
            "hcm_assignment",
            "Assignments already live in the target pod.",
            ("assignment_number", "varchar(30)"),
            ("person_number", "varchar(30)"),
            ("job_code", "varchar(30)"),
            ("department_name", "varchar(240)"),
            ("effective_start_date", "date"),
        ),
    ),
    (
        frozenset({"Core HR"}),
        _ref(
            "hcm_department",
            "Departments already live in the target pod.",
            ("name", "varchar(240)"),
            ("classification_code", "varchar(30)"),
            ("effective_start_date", "date"),
            ("status", "varchar(30)"),
        ),
    ),
    (
        frozenset({"Payroll"}),
        _ref(
            "ref_element",
            "Payroll elements defined in the target pod.",
            ("element_name", "varchar(120)"),
            ("element_type", "varchar(60)"),
            ("effective_start_date", "date"),
            ("active", "boolean"),
        ),
    ),
    (
        frozenset({"Absence"}),
        _ref(
            "ref_absence_plan",
            "Absence plans defined in the target pod.",
            ("plan_name", "varchar(120)"),
            ("plan_type", "varchar(60)"),
            ("active", "boolean"),
        ),
    ),
)


REFERENCE_BY_NAME: dict[str, Table] = {t.name: t for _, t in REFERENCE_TABLES}

# The permitted values the pod returned, by attribute: every lookup report the
# pod has loaded, in one shape, whatever headers each of those reports came
# back under.
#
# Deliberately *not* one of `REFERENCE_TABLES`, and so not one of
# `reports.TARGETS`: no administrator points a report at this table, because
# it is not filled by a report at all. A load projects every lookup report
# into `pod_attribute_lookups` (`charlie.services.pod_attributes`), and a run
# stages this table from there (`charlie.routers.runs._lookups`). That
# projection is what makes it one shape: a customer's reports spell the same
# field `CODE_Name`, `Lookup Code` and `code name`, and the projection reads
# all three into `code_name` on the way in.
#
# It is therefore the table to write a lookup rule against. The alternative -
# naming each report's own `rpt_*` table and unioning them - makes the author
# reconcile those headers by hand in every rule, and makes the rule skipped
# unless *every* report it names is loaded (`charlie.services.validation`).
# Here one table answers for all of them.
#
# `table_name` is which report a row came from, so a rule may narrow to one
# of them; `effective_date` is text rather than a date because the report
# emits `0001/01/01`, which is not one (a0017).
#
# `LOOKUP_ATTRIBUTE` is the one column a run fills itself rather than copying
# from the pod's row: it is the attribute whose *binding* brought the value
# in, which is what both the generated check and an authored rule join on.
# Named here because `charlie.routers.runs` fills it and this declares it.
LOOKUP_ATTRIBUTE = "attribute_name"

ATTRIBUTE_LOOKUPS = _ref(
    "ref_attribute_lookup",
    "Permitted lookup values the pod returned, by attribute. Every lookup report, one shape.",
    ("attribute_name", "varchar(120)"),
    ("value", "varchar(240)"),
    ("code_name", "varchar(120)"),
    ("meaning", "varchar(240)"),
    ("enabled_flag", "varchar(1)"),
    ("effective_date", "varchar(20)"),
    ("country", "varchar(120)"),
    ("lov_type", "varchar(60)"),
    ("bo_name", "varchar(120)"),
    ("component_name", "varchar(120)"),
    ("dff_name", "varchar(60)"),
    ("table_name", "varchar(60)"),
)


def snake(label: str) -> str:
    """PersonName -> person_name, 'National Identifier' -> national_identifier."""
    text = re.sub(r"[^A-Za-z0-9]+", "_", label)
    text = re.sub(r"(.)([A-Z][a-z]+)", r"\1_\2", text)
    text = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", text)
    return re.sub(r"_+", "_", text).strip("_").lower()


def staging_name(component: str) -> str:
    """The component's table: the component's own name (`PersonName`)."""
    return identifier(component, ())


def staging_table(component: str, attributes: list[AttrShape]) -> Table:
    """The table a rule is written against.

    `attr.column` is the column the workspace's registry gave the attribute,
    so this renders the table that exists. Where there is none - the catalog's
    own schema, outside any workspace - the same naming runs here, and two
    attributes whose names differ only in case get two columns instead of one
    of them vanishing.
    """
    return Table(
        staging_name(component),
        f"Rows from the transformed {component} file. One row per record.",
        staging_columns(attributes),
    )


def staging_columns(attributes: list[AttrShape]) -> tuple[Column, ...]:
    """The bookkeeping columns, the template's own, then the flexfield slots.

    The template's columns come first because they are what a rule is almost
    always written about; the fifteen slots, mostly empty in any one
    workspace, read last.

    An attribute already sitting in a flexfield slot is not added twice: the
    slot is the column it has, and the slot says whose it is.
    """
    slots = {c.name: c for c in FLEX_COLUMNS}
    columns = list(LOAD_COLUMNS)
    seen = {c.name for c in columns} | set(slots)
    for attr in attributes:
        name = attr.column or identifier(attr.name, seen)
        if name in slots:
            # A flexfield. Named in its slot, so the schema says what is in it.
            slots[name] = Column(
                name, slots[name].type, f"flexfield: {attr.name}", attr.name, attr.data_type
            )
            continue
        if name in seen:
            continue
        seen.add(name)
        notes = [n for n, on in (("user key", attr.key), ("required by HDL", attr.required)) if on]
        if attr.note:
            notes.append(attr.note)
        columns.append(
            Column(
                name,
                TYPE_MAP.get(attr.data_type, "varchar(240)"),
                ", ".join(notes),
                attribute=attr.name,
                data_type=attr.data_type,
                required=attr.required,
                key=attr.key,
            )
        )
    return (*columns, *slots.values())


def column_kind(table: Table, column: Column) -> str:
    """What a column is, for a reader being shown the table rather than DDL.

    `template` is a column the HDL template brings, `flex` one of the
    descriptive flexfield slots - filled or not - and `load` the console's own
    bookkeeping. A reference table has none of these: its columns are the data
    the pod returned.
    """
    if table.reference:
        return "data"
    if column.name in FLEX_NAMES:
        return "flex"
    return "template" if column.attribute else "load"


def portable_table(description: str, attributes: list[AttrShape]) -> Table:
    """The same rows under `PORTABLE`: what a rule reads when it is written
    for every component of a business object, or for any component at all."""
    return Table(PORTABLE, description, staging_columns(attributes))


@dataclass(frozen=True)
class RuleSchema:
    component: str
    staging: Table
    references: tuple[Table, ...]
    # The same rows named `PORTABLE`, where there is a component whose table
    # has a name of its own. None when `staging` is already that table, which
    # is how a business-object or catalog-wide rule is written.
    portable: Table | None = None

    @property
    def tables(self) -> tuple[Table, ...]:
        twin = (self.portable,) if self.portable else ()
        return (self.staging, *twin, *self.references)


def expand(sql: str, schema: RuleSchema) -> str:
    """The rule as it is parsed and as it runs: `WILDCARD` filled in with the
    table this schema's rows are in.

    A no-op on SQL that does not use it, and on SQL it has already been
    applied to, so a caller that cannot tell whether it holds what was
    written or what runs may call it either way.

    The name goes in as a rule has to write it (`sql_name`): a component's
    table is `"PersonName"`, and dropping it in bare would leave PostgreSQL
    looking for `personname`.
    """
    return _WILDCARD.sub(lambda _: sql_name(schema.staging.name), sql or "")


def build(
    component: str,
    module: str,
    attributes: list[AttrShape],
    references: tuple[Table, ...] = (),
) -> RuleSchema:
    """The schema for one component: its staging table, the built-in reference
    tables this module uses, and `references` - the library's report tables.
    A report table wins over a built-in of the same name: it is the shape the
    pod actually returned."""
    return RuleSchema(
        component,
        staging_table(component, attributes),
        _references(module, references),
        # Every component's rows answer to the portable name as well, so a
        # rule written for many components verifies and runs here unchanged.
        portable_table(f"The component being validated: {component}.", attributes),
    )


def build_portable(
    label: str,
    module: str,
    attributes: list[AttrShape],
    references: tuple[Table, ...] = (),
) -> RuleSchema:
    """The schema a rule is written against when it is not written for one
    component: `staging` alone, carrying the columns the components in reach
    have between them. Which of them a rule actually fits is a question about
    the rule, answered per component by `fits`."""
    return RuleSchema(
        label,
        portable_table(f"Rows from the component being validated ({label}).", attributes),
        _references(module, references),
    )


def _references(module: str, extra: tuple[Table, ...]) -> tuple[Table, ...]:
    """The built-in reference tables this module uses, plus the library's
    report tables. A report table wins over a built-in of the same name: it is
    the shape the pod actually returned.

    `ATTRIBUTE_LOOKUPS` is in every module's set and cannot be replaced: it is
    not a report's table, so there is no shape a report could return for it,
    and a rule written against it reads the same columns whatever the customer
    called their lookup reports.
    """
    named = {t.name: t for modules, t in REFERENCE_TABLES if "*" in modules or module in modules}
    named.update({t.name: t for t in extra})
    named[ATTRIBUTE_LOOKUPS.name] = ATTRIBUTE_LOOKUPS
    return tuple(named[name] for name in sorted(named))


def shown_tables(schema: RuleSchema) -> tuple[Table, ...]:
    """The tables to put in front of a rule's author.

    The portable twin is left out: it holds the same rows under a second name,
    and showing the same columns twice would read as two tables to join.
    """
    return tuple(
        t for t in schema.tables if not (schema.portable and t.name == schema.portable.name)
    )


def render_ddl(schema: RuleSchema) -> str:
    """The schema as CREATE TABLE text: what Claude reads.

    The author is shown the same tables as tables (`shown_tables`); a model is
    given SQL, which is the dialect it writes in.

    Every name is written as a rule has to write it (`sql_name`), quotes and
    all, so SQL copied out of this DDL reads the columns that are there.
    """
    lines: list[str] = []
    for table in shown_tables(schema):
        names = {c.name: sql_name(c.name) for c in table.columns}
        lines.append(f"-- {table.description}")
        lines.append(f"CREATE TABLE {sql_name(table.name)} (")
        name_width = max(len(n) for n in names.values())
        type_width = max(len(c.type) for c in table.columns)
        last = len(table.columns) - 1
        for index, column in enumerate(table.columns):
            shown = names[column.name]
            decl = f"    {shown:<{name_width}} {column.type}{'' if index == last else ','}"
            if column.note:
                decl = f"{decl:<{name_width + type_width + 6}} -- {column.note}"
            lines.append(decl)
        lines.append(");")
        lines.append("")
    return "\n".join(lines).strip()


# ----------------------------------------------------------------- checking
@dataclass
class Verification:
    ok: bool
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    tables: list[str] = field(default_factory=list)

    # Columns the SQL names that the schema has not got. Warnings, not errors,
    # because a name can be an alias - but a rule written for many components
    # is only offered where this comes back empty (`fits`).
    unknown_columns: list[str] = field(default_factory=list)

    # Reference tables the SQL reads: their data comes from the pod, so a run
    # checks they are loaded (`charlie.services.validation`). Filled in by
    # `verify`, which has the schema and so knows which of the tables read are
    # reference tables - a thing no longer legible in the name itself, now
    # that a component's table is called after the component.
    references: list[str] = field(default_factory=list)


def _listing(names: set[str]) -> str:
    return ", ".join(sorted(names))


def output_names(sql: str, schema: RuleSchema | None = None) -> set[str] | None:
    """The column names the rule's rows come back under, or None if unreadable.

    None where the query does not say: a `SELECT *`, or an expression with no
    alias, whose name PostgreSQL decides. Callers that use this to refuse
    something must treat None as "no opinion", because a rule that selects
    everything does in fact return `line_number`.

    `schema` fills in `WILDCARD` first. Without it a rule that uses the
    wildcard does not parse, and "no opinion" would quietly stand in for an
    answer this can give perfectly well - so a caller that has the schema
    passes it.
    """
    if schema is not None:
        sql = expand(sql, schema)
    try:
        tree = sqlglot.parse_one(sql, read="postgres")
    except sqlglot.errors.ParseError:
        return None
    select = tree.find(exp.Select)
    if select is None:
        return None
    found: set[str] = set()
    for item in select.expressions:
        if isinstance(item, exp.Star) or item.find(exp.Star):
            return None
        name = item.alias_or_name
        if not name:
            return None
        found.add(name)
    return found or None


def _written_quoted(node: Any) -> bool:
    """Whether the name was written in quotes."""
    return bool(isinstance(node, exp.Identifier) and node.quoted)


def _as_read(name: str, quoted: bool) -> str:
    """The name PostgreSQL will look for. Quoted, it is taken as written;
    bare, it is folded to lower case - which is what makes `FROM PersonName`
    reach for `personname` and miss the table called `"PersonName"`."""
    return name if quoted else name.lower()


def _spelling(name: str, quoted: bool, among: Collection[str]) -> tuple[str, str]:
    """What this reference reaches among `among`, and what it was reaching for.

    The first is the name it finds, empty where there is nothing of that name.
    The second is the name that differs from it only in case: the author meant
    that one and wrote it in a case PostgreSQL will not match, which is worth
    a sentence of its own rather than "no such column".
    """
    wanted = _as_read(name, quoted)
    if wanted in among:
        return wanted, ""
    folded = {held.lower(): held for held in among}
    return "", folded.get(name.lower(), "")


def _dual_note(schema: RuleSchema) -> str:
    """Oracle's one-row table, named in a query that will run on PostgreSQL.

    A Fusion consultant writes FROM dual by reflex, and listing the tables
    that are here is no help to somebody who was never after a table: there
    is nothing to put in dual's place because PostgreSQL wants no FROM at
    all. So this says that, and says what the FROM is for where the rule is
    meant to read the rows being loaded.
    """
    return (
        # Prose about SQL, not SQL: the words FROM and SELECT in a sentence
        # are what the injection check is seeing.
        "There is no dual here, and no need for one: these rules run on "  # noqa: S608
        "PostgreSQL, where a SELECT stands without a FROM. Delete FROM dual "
        "and the rest of the query works as written. To flag loaded records "
        f"the FROM wants {sql_name(schema.staging.name)} instead, because a "
        "rule that reads no table flags none."
    )


def _case_note(written: str, meant: str, where: str) -> str:
    """Why a name that is almost right does not resolve."""
    return (
        f"{written} is spelt {sql_name(meant)}{where}. PostgreSQL reads a quoted name "
        "exactly as written and folds an unquoted one to lower case, so write the quotes."
    )


def verify(sql: str, schema: RuleSchema) -> Verification:
    """The static gate, then the SQL against this component's schema.

    Unknown tables block saving. Unknown columns are warnings: a name can be
    an output alias or come from a subquery, which only running it settles
    (the library's Test runs it against empty tables and reports for sure).

    The wildcard is filled in before anything looks at the SQL, so what is
    checked is what will run, and an error names the table the author will
    see in the run rather than the word they typed.

    Case is part of the name. A table is `"PersonName"` and a column
    `"PersonNumber"`, so `FROM PersonName` asks PostgreSQL for `personname`
    and gets nothing; a check that matched it anyway would pass a rule that
    could only fail in the run, so the spelling is checked and the author is
    told which one the table has.
    """
    sql = expand(sql, schema)
    gate = sql_check.check(sql)
    if not gate.ok:
        return Verification(False, errors=gate.errors)
    tree = sqlglot.parse_one(sql, read="postgres")
    known = {t.name: t for t in schema.tables}
    ctes = {str(c.alias) for c in tree.find_all(exp.CTE)}

    errors: list[str] = []
    warnings: list[str] = []
    aliases: dict[str, str] = {}
    read: list[str] = []
    # Columns named that the schema has not got. Only reached when the tables
    # are all known, and empty otherwise: with a table missing there is
    # nothing to judge a column against.
    flagged: set[str] = set()
    for table in tree.find_all(exp.Table):
        name = table.name
        if name in ctes:
            continue
        found, meant = _spelling(name, _written_quoted(table.this), known)
        if table.args.get("db") or not found:
            shown = table.sql(dialect="postgres")
            if name.lower() == "dual" and not table.args.get("db"):
                errors.append(_dual_note(schema))
            elif meant and not table.args.get("db"):
                errors.append(f"Table {_case_note(shown, meant, '')}")
            else:
                errors.append(
                    f"Table {shown} does not exist here. "
                    f"Available: {_listing({sql_name(t) for t in known})}."
                )
            continue
        read.append(found)
        aliases[table.alias_or_name] = found

    if not errors:
        if not read:
            warnings.append("The SQL reads no table.")
        elif schema.staging.name not in read:
            warnings.append(
                f"The SQL never reads {sql_name(schema.staging.name)}, "
                "so it can't flag any loaded record."
            )
        output = {str(a.alias) for a in tree.find_all(exp.Alias)}
        only = set(read) if len(set(read)) == 1 and not ctes else set()
        for column in tree.find_all(exp.Column):
            name, prefix = column.name, column.table
            if not name or name in flagged:
                continue
            quoted = _written_quoted(column.this)
            if prefix:
                key, meant = _spelling(prefix, _written_quoted(column.args.get("table")), aliases)
                if not key:
                    if not meant:
                        continue  # a subquery's alias: its columns are its own
                    flagged.add(name)
                    warnings.append(_case_note(f"{prefix}.{name}", meant, " here"))
                    continue
                note = _column_note(name, quoted, known[aliases[key]], f"{prefix}.{name}")
                if note:
                    flagged.add(name)
                    warnings.append(note)
            elif only:
                target = known[next(iter(only))]
                note = _column_note(name, quoted, target, name)
                if note and name not in output:
                    flagged.add(name)
                    warnings.append(note)
    return Verification(
        not errors,
        errors,
        warnings,
        sorted(set(read)),
        sorted(flagged),
        sorted({t for t in read if t in {r.name for r in schema.references}}),
    )


def _column_note(name: str, quoted: bool, table: Table, label: str) -> str:
    """Why this column reference does not resolve, or "" when it does."""
    columns = table.column_names()
    found, meant = _spelling(name, quoted, columns)
    if found:
        return ""
    if meant:
        return _case_note(label, meant, f" in {sql_name(table.name)}")
    return (
        f"{label} is not a column of {sql_name(table.name)}. "
        f"Columns: {_listing({sql_name(c) for c in columns})}."
    )


def fits(sql: str, schema: RuleSchema) -> bool:
    """Whether this rule could run against this component.

    Everything it names has to be here: an unknown table is an error already,
    and an unknown column is the warning that decides it. A rule written for a
    business object is offered to the components it fits and no others, so an
    analyst is never handed one that could only error.
    """
    verdict = verify(sql, schema)
    return verdict.ok and not verdict.unknown_columns
