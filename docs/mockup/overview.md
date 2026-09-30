# Overview

- **Mockup route:** `#/overview`, signed in as `admin`
- **Source:** `mockup/web/js/pages/overview.js`
- **Breadcrumb:** ⌂ Overview

## Page

```text
div.content
  div.page
    div.page-header
      div
        h1 "Overview"
        p "Where things stand across every pod and workspace."
      div.page-actions
        button.btn.btn-primary [data-act="newWorkspace"] "+ New workspace"
    div.stat-grid
      div.stat-card
        h3 "Workspaces"
        div.val "4"
      … 3 more div.stat-card
    div.panel
      div.panel-header
        div
          h2 "Recent runs"
        a.btn.btn-sm [href="#/runs"] "View all"
      div.table-wrap
        table.table
          thead
            tr
              th "Run"
              th "Workspace"
              th "Component"
              th "Result"
              th "When"
          tbody
            tr
              td.num "#2485"
              td "Stark Sandbox"
              td "Department"
              td
                span.pill.success "Passed"
                  span.pill-dot
              td.dim "5 min ago"
            … 4 more tr
```
