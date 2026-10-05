# Run history

- **Mockup route:** `#/runs`, signed in as `admin`
- **Source:** `mockup/web/js/pages/runs.js`
- **Breadcrumb:** ⌂ Run history

## Page

```text
div.content
  div.page
    div.page-header
      div
        h1 "Run history"
        p "Every validation run, newest first."
    div.panel
      div.table-wrap
        table.table
          thead
            tr
              th "Run"
              th "Workspace"
              th "Component"
              th "Result"
              th "By"
              th "When"
              th
          tbody
            tr
              td.num "#2485"
              td "Stark Sandbox"
              td "Department"
              td
                span.pill.success "Passed"
                  span.pill-dot
              td
                span.user-chip "john.doe"
                  span.dot "J"
              td.dim "5 min ago"
              td.right
                button.btn.btn-sm [data-act="inspect"] "Detail"
            … 4 more tr
```

## Dialog: Run detail

Opened by: `Detail`

```text
div.modal-box
  div.modal-head
    h2 "Run #2485 — Department"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.code-block
      span.ok "✓ 42 records checked, nothing flagged."
      span.dim2 "No approved, active rules ran for this component."
  div.modal-foot
    button.btn.btn-primary "Close"
```
