# Charlie Console

A clickable mockup of the HDL validation console, running as a local web app.
No dependencies, no build step, no Node — system Python 3 serves it and a JSON
file stores it.

```bash
python3 run.py            # http://127.0.0.1:8420
python3 run.py --open     # ...and open a browser
python3 run.py --port 9000
python3 run.py --reset    # reseed data/state.json first
```

## The model

Five ideas, and everything else hangs off them.

| Concept | What it is |
| --- | --- |
| **Pod** | One customer environment in a single record: the tenant, its HCM instance, the endpoint, and the service account that loads into it (`ACME-UAT / ACME Corporation / UAT / SVC_HDL_UAT`). Customers, instances and credentials are not separate things. |
| **Workspace** | An admin-created working area bound to exactly one pod. It carries its own HDL structure and its own member list. |
| **HDL structure** | The slice of the catalog a workspace covers, chosen at creation time. There is no global catalog page; the catalog is a *library* you configure a workspace from. |
| **Rule** | A name, a target component and read-only PostgreSQL. Every row the query returns is a finding. Rules live in a shared library and workspaces attach the ones they need. |
| **Run** | An execution of a component's active rules, with a per-rule result list. |

Three rules are enforced by the server, not just hidden in the UI:

- **Only administrators create workspaces.** `POST /api/workspaces` returns 403 for anyone else.
- **Only administrators register pods.** An analyst cannot add a pod or put a service account on one — every write under `/api/pods`, including the test handshake, is admin-only.
- **Analysts are scoped by workspace membership.** `GET /api/state` never sends an analyst a workspace, pod, rule or run they cannot reach — there is no customer or instance grant anywhere in the model.

A pod with no service account cannot be validated: `POST /api/runs` returns 409 until an administrator adds one.

## Rules are a library

Two kinds of rule sit in the library, and a workspace attaches what it needs from
its own **Rules** tab. That is what the Add rules button is for.

### Approval

**Anyone can write a rule** — analysts included. It does not reach a workspace
until it has been through three states:

| State | How it gets there | What it can do |
| --- | --- | --- |
| **Draft** | saved by its author | nothing yet; can be tested and edited |
| **Configured** | a test run completed cleanly | waiting for an administrator |
| **Approved** | an administrator approved it | workspaces can attach it |

**Only approved rules are available inside a workspace.** The add-rules picker
lists nothing else, and `POST /api/workspaces/<id>/rules` refuses a rule that is
not approved even if the id is supplied directly.

An administrator can **send a rule back** with a note saying what needs changing;
it returns to draft and the note shows on the row for its author. Editing a
rule's SQL also returns it to draft — the tested version is gone, so the testing
starts again.

Authors manage their own rules until approval; after that only an administrator
can change or delete one.

Every rule carries a **description** in plain English — what it checks and why.
It is asked for when the rule is written, shown wherever the rule appears (the
library, a workspace's Rules tab, the add-rules picker), and editable afterwards
from **Edit** on the library row. Describe mode edits that same field rather than
keeping a second one: the sentence you hand to Claude is the sentence the next
person reads.

A rule either targets one component — chosen as **module › business object ›
component**, e.g. `Core HR › Worker › PersonName` — or is **common**, fitting any
component. That choice is the first thing the rule builder asks.

**Component rules** name their columns, so they fit the one they were written for:

```sql
SELECT line_number, person_number
FROM stg_person_name
WHERE person_number IS NULL OR btrim(person_number) = ''
```

**Common rules** are written against *attribute classes* rather than column
names — "any required attribute", "any date attribute", "any text attribute" —
so one rule fits every component that has them. A class resolves, at the moment
the rule is used, to whichever of that component's columns belong to it, OR'd
together: *any required attribute is empty* flags a record if any one of them is.

That is why a common rule has no stored SQL. `Required attributes must be filled
in` becomes a check over `legislation_code, name_type, effective_start_date,
last_name` on `PersonName`, and a different set on `Department` — one library
entry, real column names everywhere.

Common rules are written in the condition builder (English and hand-written SQL
would both name one component's columns, which is the thing they must not do),
and the builder offers a preview component so you can see the SQL it produces.
Four also ship built in:

| Rule | Needs |
| --- | --- |
| Required attributes must be filled in | at least one required attribute |
| Key attributes must be unique | at least one key attribute |
| No leading or trailing spaces | at least one text attribute |
| Dates must not be in the future | at least one date attribute |

A component that cannot support a common rule is refused with the reason —
`ElementEntry` has no date attributes, so the dates rule will not attach there.

Every rule in the library has an **SQL** button. A component rule shows its
stored SQL; a generic rule has none to store, so the preview generates it against
whichever component you pick from the ones it fits.

### Three ways to write one

Step 2 of the rule builder reaches the same result by three routes:

| Mode | What you do |
| --- | --- |
| **Build** | Pick a column, an operator and a value; combine rows with AND or OR. No SQL. |
| **Describe** | Say it in English; Claude writes the SQL. |
| **SQL** | Type it yourself. |

For a common rule only **Build** is offered. **Build** is the default everywhere,
and operators follow the field's type — a text
column gets `is`, `is not`, `contains`, `starts with`, `ends with`,
`matches pattern`, `is one of`, `is empty`, `is longer than`; number and date
columns get `is less than`, `is at least`, `is between`, `is not between`; dates
also get `is in the future` and `is in the past`. Conditions describe what makes
a record *wrong*, because every row a rule returns is a finding.

The SQL is assembled in `server/conditions.py`, not in the browser, so quoting,
type checking and operator semantics live in one place: a date value must be
`YYYY-MM-DD`, a number must be numeric, and text is escaped (`O'Brien` becomes
`'O''Brien'`). What comes back is verified against the schema like any other SQL.

### Attaching

The same common rule can be attached to several components in one workspace, so
an attachment is addressed by workspace **and** component. Which rules can be
added where is decided server-side by `GET /api/workspaces/<id>/rules/available`,
so the browser never has to reason about fit.

Attaching is admin-only; any workspace member can switch an attached rule on or
off. The four built-in common rules cannot be deleted; ones you author can. Deleting a workspace drops
its attachments and leaves the library untouched.

Each workspace also records how it loads a component: the **required**, **key**
and **include** switches on the Attributes tab are saved per workspace, layered
over the catalog's defaults. Administrators set them; analysts see them locked.

## Cloning a workspace

**Clone** on the Workspaces list opens the same four-step wizard, pre-filled from
the workspace you picked, with every step still editable — so the three things
that usually differ between two workspaces are the three things you choose:

1. **Pod** — point the copy at a different environment
2. **HDL structure** — start from the source's slice of the catalog and trim or extend it
3. **Access** — start from the source's members and change who gets in

Everything else is carried over: the rules attached to each component and the
per-workspace attribute settings. Both are filtered to the structure you kept, so
trimming `Department` out of the copy drops the rules attached to it rather than
leaving them dangling.

The copy shares no state with its source — structure, rule attachments and
attribute overrides are all deep-copied, so switching a rule off in the clone or
retargeting its pod leaves the original untouched.

## Changing a workspace after the fact

A workspace's structure is not fixed at creation. **Edit structure** — on the
Workspaces list, or from *edit* beside the HDL structure heading inside the
workspace — opens the same picker the wizard uses, pre-filled with what the
workspace carries:

- tick to add a component, a business object or a whole module
- untick to remove
- **Take components from another workspace** lists that workspace's components
  one by one and you pick the ones you want

Copying only ever adds. Components this workspace already carries are left out of
that list entirely — it counts them ("3 components left out — already here") but
never offers them — so a copy cannot overwrite a component that already has rules
attached or attribute settings of its own. A donor whose components are all
already here says so rather than presenting an empty list.

The editor works on a copy, so nothing changes until you save, and it says what
the edit will do before you commit: which components are being added (marked in
the tree), and which removals will detach rules, with counts.

Removing a component takes its rule attachments and its attribute settings with
it, rather than leaving them attached to something the workspace no longer
carries. A workspace cannot be emptied entirely.

## Navigation

The sidebar splits by who a page is for. An analyst sees one flat list; an
administrator sees both groups.

| | Analyst | Administrator |
| --- | --- | --- |
| | — | Overview |
| **Workspace** | My workspaces · Rule library · Run history | Workspaces · Rule library · Run history |
| **Administration** | — | Pods · Users · AI assistant |

## Layout

```
run.py              entry point: arg parsing, then server/app.py
server/
  app.py            HTTP plumbing — static files for web/, JSON for /api
  api.py            endpoints + access rules (the interesting file)
  schema.py         component -> staging table; SQL verification
  conditions.py     the condition builder: operators -> SQL
  generic_rules.py  the four built-in common rules
  ai.py             English -> SQL via Claude, with a local fallback
  store.py          load/save/reset over data/state.json
data/
  seed.json         pristine demo data — pods, workspaces, HDL catalog,
                    attribute metadata and reference tables
  state.json        live store, gitignored, safe to delete
web/
  index.html        the shell: sidebar, topbar, content, modal, toast
  css/              tokens -> base -> layout -> components
  js/
    main.js         boot
    router.js       hash routes, nav, one delegated listener for everything
    store.js        client cache + tree selection
    api.js          fetch wrappers
    util.js         esc(), relTime(), countStructure()
    ui/             modal, toast, chips, the shared HDL structure picker
    pages/          one file per screen, listed in pages/index.js
    views/          a screen's second state (the opened workspace)
    wizards/        workspace (4 steps) and rule (4 steps, incl. AI assist)
legacy/
  charlie-console-v1.html   the original single-file mockup, kept for reference
```

## How a page works

A page is a module exporting one object. The router renders it and routes its
events; the page itself never attaches a listener.

```js
export default {
  id: "pods",                        // also its hash route: #/pods
  icon: "◫",
  roles: ["admin"],                  // "admin" | "analyst"
  label: (store) => "Pods",          // sidebar text
  crumb: (store) => ["Pods"],        // breadcrumb segments
  render(store, ctx) { return `<div data-act="add">…</div>`; },
  actions: {
    add(el, store, ctx) { /* el.dataset carries the arguments */ },
  },
};
```

`data-act="add"` on any element — clicked or changed — calls `actions.add`.
Extra `data-*` attributes arrive as `el.dataset`. `ctx.reload()` re-fetches from
the server and repaints; `ctx.rerender()` repaints from the cache you already
hold; `ctx.go(id)` navigates.

**To add a screen:** drop a file in `web/js/pages/` and add it to the array in
`pages/index.js`. Nav order is that array's order. Nothing else to register.

**Workspaces is one page with two states.** `#/workspaces` lists them;
`#/workspaces/3` opens that one in place, with a link back to the list. The
detail half lives in `web/js/views/workspaceDetail.js` and the page merges its
actions in, so there is a single nav entry and the URL says where you are —
deep links and the browser back button both work.

**To add an endpoint:** write the function in `server/api.py` and add a row to
`ROUTES`. Handlers also receive `ctx["query"]` for query-string params. Handlers take a `ctx` of `{state, user, body, params}` and return
`(status, payload)`. Wrap writes in `store.mutate()` so they are locked and
persisted.

## Accounts

Switch accounts from the picker at the bottom of the sidebar — it swaps the
`X-Charlie-User` header, so the server re-scopes everything.

| Account | Role | Sees |
| --- | --- | --- |
| `admin` | Administrator | Everything, plus Rule library / Pods / Users / AI assistant |
| `user` | Analyst | ACME UAT Migration, ACME Prod Cutover |
| `Priya` | Analyst | Global Payroll Load |
| `john.doe` | Analyst | Stark Sandbox |

The ⟲ button in the topbar reseeds the demo data.

## Notes and limits

- There is no authentication. The account is a request header, which is fine for
  a mockup and is not a login.
- Pod passwords are deliberately never written to disk — only the service account
  name and a `secret_set` flag are stored. The Test button is a mock handshake
  driven by a seeded `reachable` flag, not a real sign-in.
- Rules are stored and verified but never executed — there is no PostgreSQL
  behind this. A run's findings come from a stable hash of the rule and
  component, so the same run always gives the same answer without pretending to
  execute anything.
- Severity, stage, version and publish state were removed: none of them changed
  what the console did, and they crowded every list.

- The live Claude call is written against the documented Messages API but has not
  been exercised here — this machine has no SDK and no credential, so only the
  fallback path has run end to end.
