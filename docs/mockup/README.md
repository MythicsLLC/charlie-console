# The mockup, written down

The structure of every page and dialog in `mockup/`: which elements, which
classes, which labels. Read the page you are working on instead of running the
mockup and taking screenshots.

**Generated** by `e2e/tools/mockup-outline.mjs`
(`pnpm --filter @charlie/e2e mockup:outline`). Do not edit by hand. The
mockup is frozen, so these only change if it does.

| Page | Route | As | Dialogs |
| --- | --- | --- | --- |
| [The shell](shell.md) | every page | admin | — |
| [Overview](overview.md) | `#/overview` | admin | — |
| [Workspaces](workspaces.md) | `#/workspaces` | admin | New workspace, Edit structure, Clone |
| [Workspace: the business-object screen](workspace-business-object.md) | `#/workspaces/1` | admin | Upload Customer Data, Create DAT file, Push to cloud, Edit structure (from the tree) |
| [Workspace: a component and its nine steps](workspace-component.md) | `#/workspaces/1` | admin | — |
| [Run history](runs.md) | `#/runs` | admin | Run detail |
| [Audit](audit.md) | `#/cloudUpload` | admin | An upload |
| [Logs](logs.md) | `#/logs` | admin | — |
| [Rule library](rules.md) | `#/rules` | admin | New rule, A rule’s SQL, Edit rule |
| [Report Library](report-library.md) | `#/reportLibrary` | admin | Add by path, Browse BI catalog, Configure, Run |
| [HDL Library](hdl-library.md) | `#/hdlLibrary` | admin | Add module, Add BO, Add Component, Add template file |
| [Pods](pods.md) | `#/pods` | admin | Add pod, Edit pod, Miscellaneous setup, Load Common Lookup and ValueSets |
| [Users](users.md) | `#/users` | admin | Add user, Access |
| [AI assistant](ai-assistant.md) | `#/models` | admin | — |
| [Upload dashboard](dashboard.md) | `#/dashboard` | acme.customer | An upload |
| [My workspaces (analyst)](analyst-workspaces.md) | `#/workspaces` | user | — |

## Reading an outline

```text
div.stat-card                      an element and its classes
  h3 "Pushes"                      its own text, in quotes
  button.btn [data-act="add"]      attributes that matter, in brackets
  … 4 more tr.audit-row            repeats: one row or card in full, then a count
  div.jr-compact  (hidden at this width)
```

- Taken at 1536×900, light theme, with the seed data (`mockup/data/seed.json`).
- **Values are not here.** Sizes, colours and spacing are in
  `mockup/web/css/`, and `apps/web/src/app/mockupParity.test.ts` holds the
  port to them. This says where each class goes.
- The dark theme is not recorded: it is not carried over (plan §B1).
