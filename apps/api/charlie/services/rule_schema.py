"""The SQL schema a validation rule is written against, and checks against it.

Every HDL component becomes a staging table, `stg_<component>`, whose columns
come from the attributes the workspace loads, so the schema a rule author (or
Claude) sees is derived from the same source as the journey: it can't drift.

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
# component's own `stg_person_name` for a rule written for one component, and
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
WILDCARD_NAME = "component"  # the word inside the braces, as a reason spells it
WILDCARD = f"{{{WILDCARD_NAME}}}"
# As the author typed it: the case inside the braces, and a space either side
# of the word, are not worth a refusal.
_WILDCARD = re.compile(r"\{\s*" + WILDCARD_NAME + r"\s*\}", re.IGNORECASE)

LIMIT = 63  # PostgreSQL truncates an identifier past this many bytes

# Words that cannot be read back as a bare column reference. A column may
# legally be called "order", but `SELECT order FROM stg_x` is a syntax error,
# and a rule author should never have to know why.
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


def column_for(name: str, taken: Collection[str]) -> str:
    """The column an attribute takes, given the names already spoken for.

    `PersonNumber` and `Person_Number` both snake to `person_number`; the
    second takes `person_number_2`. Neither is dropped, which is what this
    module did with the one it saw second until a0023.
    """
    base = snake(name) or "column"
    if base[0].isdigit():
        base = f"_{base}"  # an identifier may not open with a digit
    if base in RESERVED:
        base = f"{base}_"
    for attempt in range(1, 1000):
        suffix = "" if attempt == 1 else f"_{attempt}"
        candidate = base[: LIMIT - len(suffix)] + suffix
        if candidate and candidate not in taken:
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


def snake(label: str) -> str:
    """PersonName -> person_name, 'National Identifier' -> national_identifier."""
    text = re.sub(r"[^A-Za-z0-9]+", "_", label)
    text = re.sub(r"(.)([A-Z][a-z]+)", r"\1_\2", text)
    text = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", text)
    return re.sub(r"_+", "_", text).strip("_").lower()


def staging_name(component: str) -> str:
    return "stg_" + snake(component)


def staging_table(component: str, attributes: list[AttrShape]) -> Table:
    """The table a rule is written against.

    `attr.column` is the column the workspace's registry gave the attribute,
    so this renders the table that exists. Where there is none - the catalog's
    own schema, outside any workspace - the same naming runs here, and two
    attributes that snake alike get two columns instead of one of them
    vanishing.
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
        name = attr.column or column_for(attr.name, seen)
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
    """
    return _WILDCARD.sub(lambda _: schema.staging.name, sql or "")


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
    the shape the pod actually returned."""
    named = {t.name: t for modules, t in REFERENCE_TABLES if "*" in modules or module in modules}
    named.update({t.name: t for t in extra})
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
    """
    lines: list[str] = []
    for table in shown_tables(schema):
        lines.append(f"-- {table.description}")
        lines.append(f"CREATE TABLE {table.name} (")
        name_width = max(len(c.name) for c in table.columns)
        type_width = max(len(c.type) for c in table.columns)
        last = len(table.columns) - 1
        for index, column in enumerate(table.columns):
            decl = f"    {column.name:<{name_width}} {column.type}{'' if index == last else ','}"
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

    @property
    def references(self) -> list[str]:
        """Reference tables the SQL reads (their data comes from the pod)."""
        return [t for t in self.tables if not t.startswith("stg_") and t != PORTABLE]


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


def verify(sql: str, schema: RuleSchema) -> Verification:
    """The static gate, then the SQL against this component's schema.

    Unknown tables block saving. Unknown columns are warnings: a name can be
    an output alias or come from a subquery, which only running it settles
    (the library's Test runs it against empty tables and reports for sure).

    The wildcard is filled in before anything looks at the SQL, so what is
    checked is what will run, and an error names the table the author will
    see in the run rather than the word they typed.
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
        if table.args.get("db") or name not in known:
            shown = table.sql(dialect="postgres")
            errors.append(f"Table {shown} does not exist here. Available: {_listing(set(known))}.")
            continue
        read.append(name)
        aliases[table.alias_or_name] = name

    if not errors:
        if not read:
            warnings.append("The SQL reads no table.")
        elif schema.staging.name not in read:
            warnings.append(
                f"The SQL never reads {schema.staging.name}, so it can't flag any loaded record."
            )
        output = {str(a.alias) for a in tree.find_all(exp.Alias)}
        only = set(read) if len(set(read)) == 1 and not ctes else set()
        for column in tree.find_all(exp.Column):
            name, prefix = column.name, column.table
            if not name or name in flagged:
                continue
            if prefix:
                target = aliases.get(prefix)
                if target is None:
                    continue  # a subquery's alias: its columns are its own
                if name not in known[target].column_names():
                    flagged.add(name)
                    warnings.append(
                        f"{prefix}.{name} is not a column of {target}. "
                        f"Columns: {_listing(known[target].column_names())}."
                    )
            elif only:
                target = next(iter(only))
                if name not in known[target].column_names() and name not in output:
                    flagged.add(name)
                    warnings.append(
                        f"{name} is not a column of {target}. "
                        f"Columns: {_listing(known[target].column_names())}."
                    )
    return Verification(not errors, errors, warnings, sorted(set(read)), sorted(flagged))


def fits(sql: str, schema: RuleSchema) -> bool:
    """Whether this rule could run against this component.

    Everything it names has to be here: an unknown table is an error already,
    and an unknown column is the warning that decides it. A rule written for a
    business object is offered to the components it fits and no others, so an
    analyst is never handed one that could only error.
    """
    verdict = verify(sql, schema)
    return verdict.ok and not verdict.unknown_columns
