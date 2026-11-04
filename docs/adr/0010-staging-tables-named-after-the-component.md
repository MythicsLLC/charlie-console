# 0010. A component's staging table is named after the component

- **Status:** Accepted
- **Date:** 2026-11-04

## Context

A workspace's transformed rows live in a table of its own
(`charlie.services.staging`, designed in
`docs/superpowers/specs/2026-10-13-workspace-staging-tables-design.md`). That
design named the table `stg_` plus the component snaked down to lower case, and
each column the attribute snaked the same way: `ws_7.stg_person_name`, with
`person_number` and `effective_start_date` in it. The `stg_` prefix kept the
rule-facing namespace tidy beside `ref_`, `hcm_` and `rpt_`.

Nothing an analyst reads is spelt that way. The HDL template says `PersonName`
and `PersonNumber`; the journey's grid, the attributes page, a reason's
`{token}` and the failed-records workbook all say `PersonNumber`. Only the SQL
said `person_number`, so a rule's author translated every name by hand - once
into the query and again into the sentence beside it - and a finding named a
column nobody could search the template for.

## Decision

The table is named after the component and each column after its attribute, as
HDL spells them: `ws_7."PersonName"`, holding `"PersonNumber"` and
`"EffectiveStartDate"`. Only what cannot stand in an identifier is changed - a
space becomes an underscore, a leading digit takes one in front, the name is
cut to PostgreSQL's 63 bytes, and two names that differ only in case take two
columns (`rule_schema.identifier`).

The console's own columns keep their names, because they are not the
template's: `line_number`, `load_id`, `unreadable`, and the fifteen `flex`
slots a descriptive flexfield lands in.

PostgreSQL folds an unquoted identifier to lower case, so a name that is not
plain lower case is written quoted - `SELECT "PersonNumber" FROM "PersonName"`.
`rule_schema.sql_name` is the only place that decides whether a name needs its
quotes, and everything that writes a name into SQL or puts one in front of an
author goes through it: the rendered DDL, the schema the editor shows, the
built-in common rules, the wildcard's expansion and the sandbox's views.
`rule_schema.verify` holds the other end: a rule that names a column in the
wrong case is told which spelling the table has, instead of passing the check
and failing in the run.

A reason's `{token}` is not SQL. It is matched by name, without case and
without quotes, so `{PersonName.PersonNumber}` and `{personnumber}` both
render.

## Consequences

- The word an analyst reads in the template is the word in the SQL, the
  reason, the grid and the finding. There is one vocabulary, not two.
- Rule SQL carries quotes. The DDL an author (or Claude) is shown spells every
  name as it has to be written, and the assistant's prompt says so.
- `stg_` no longer separates the staging namespace from the reference tables.
  Reference tables stay `ref_`/`hcm_`/`rpt_` and are lower case; a component's
  table is named after a component, which no report's name can take (a
  report's table is lower case and `rpt_`-prefixed). `staging` and `component`
  - the portable name and the wildcard - are refused as report table names.
- Migration `a0038` renames the tables, their columns, the names recorded for
  them and the SQL and reasons of every stored rule, in both directions. It is
  the one migration that is **not** backwards-compatible for a release (§9 of
  the production plan): the previous image looks for the old names. It goes out
  with the build that reads the new ones.
- Two attributes whose names differ only in case now take two columns rather
  than one; before, they snaked into one name and the second took a `_2`.
