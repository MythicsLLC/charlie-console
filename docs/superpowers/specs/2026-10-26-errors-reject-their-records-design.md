# An error rejects its records, and the rest of the load goes

- **Status:** Design approved in conversation (2026-10-26); built in the same
  pass at the author's instruction, so no separate implementation plan
- **Roadmap:** `docs/PRODUCTION_PLAN.md` §5.1 step 1 (the .dat), §5.3
  (validation); completes the three verdicts a0024 gave a rule
- **Migration:** `a0029_errors_reject_their_records`, data only

## Goal

The .dat carries the records that passed. A record its validation rejected is
left out of the file and the rest of the component loads without it.

## What was happening

A rule said two things that were set separately: `severity`, what a finding
means, and `include_in_dat`, what becomes of the record. The defaults were
"error" and "the record loads anyway", and they contradicted each other.

Worse, an error failed its run, and `routers/runs.py` clears `validated_at`
on a run that failed. `routers/dat.py` only takes components that are
validated, so **one flagged row took the whole component out of the file** —
the nine thousand good records with it — and a mandatory component did it to
the entire business object with a 409.

The only way to load the good rows was to call the rule a **warning** and tick
"not in .dat", which says the opposite of what its author meant and reports
the finding as information. The rule editor had already stopped offering the
two as separate choices (`RulesPage.tsx`: `const includeInDat = severity !==
'error'`) and said "Error — exclude from the load". The API never caught up,
so the console's own screen described behaviour it did not have.

## Decisions

| Question | Decision | Why |
| --- | --- | --- |
| Which records are left out | Those flagged by an **error**. Warnings load | `Outcome.warnings` has always been documented as "findings that do not stop the load"; severity is where this already lived |
| What still fails a run | A finding whose records would **load anyway**, and a check that **could not run** | In the first the file would carry records the rule rejected and nothing further on would say so; in the second nothing judged those rows, so none of them can be called passed |
| The run's verdict otherwise | **Passed**, with the count of what it left out | `validated_at` is what the .dat reads. A run that failed over records it is leaving out would take the component out of the file - which is the bug |
| A new status (`Passed with exclusions`) | No | `RunStatus` is a database enum, and the count already rides on the run (`RunOut.excluded`). The screen says "Validated, with records left out" and takes the warn tone; the check itself still reads *Failed* in the list |
| `include_in_dat` | Kept, as the override | On an error it means "flag these and load them anyway", and such a rule fails its run. It is the only way to say that, and warnings that keep their records out still work |
| Its default | Follows the severity, decided when the rule is written (`routers.rules._loads_anyway`) | One choice, not two that can contradict each other - which is what the rule editor already does |
| On a PATCH that changes the severity | The flag follows, unless it was sent | Keeping it would quietly make the new severity mean something it does not |
| Built-in HDL checks | Reject too | A record with no mandatory value, a lookup the pod does not hold, or a duplicate user key is a record the file is better off without. Every generated check selects `line_number`, so it can name them |
| Dates and numbers are readable | Still stops the component | It is counted at transform time and kept as a sample of fifty, so on a bad workbook it cannot say *which* records it failed - and rejecting records needs the list, not the count. The dates have to be made readable, not loaded around |
| A component with nothing left | Left out of the file, with the reason | A METADATA line and no records under it is not a load: HDL is handed a component to do nothing about, and the file looks as if it carries one |
| Every component empty | 409, naming the Validate step | A .dat built from nothing pushes clean and changes nothing in the pod, which is the worst way to find out |

## The cost

An error rule must now return `line_number`: rejecting records needs the list
of them. This was already true of any rule that kept its records out, and it
is checked when the rule is written (400, "it has to be able to name them")
rather than discovered at run time. A rule that only counts can still be
written — as a warning.

## Migration

`a0029` sets `include_in_dat = false` on every rule whose severity is
`error`. Warnings are untouched, including those that keep their records out:
that pairing was the only way to do this before, and it still says what it
says.

Runs already recorded are left alone. One that passed had nothing flagged;
one that failed left its component unvalidated and out of every .dat, which
is where it stays until it is run again.

## What the analyst sees

- **Validate**: "Validated, with records left out", in the warn tone, with
  *N records rejected and left out of the .dat; the rest load*. The check
  that rejected them still reads **Failed** in the list, naming its column.
- **Failed records** workbook: unchanged. Every rejected record is in it with
  the reason it was rejected — it is built from `flagged`, not from what the
  file kept.
- **Rules**: the tags now mark only the pairing that is *not* what the
  severity means — `loads anyway` on an error, `not in .dat` on a warning.
- **Review .dat** and the **Create DAT file** card: the counts say how many
  were rejected.

## Testing

- `test_rule_verdicts.py`: an error rejects its records and the component
  still validates; the override still stops it; a rule that cannot name its
  records is refused when it is written.
- `test_lookup_validation.py`: a value the pod's lookup does not permit is
  left out and the other records load.
- `test_dat_api.py`: a component whose every record was rejected is left out
  of the file with its reason; a file with nothing left is refused.
