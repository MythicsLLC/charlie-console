# Report Library

- **Mockup route:** `#/reportLibrary`, signed in as `admin`
- **Source:** `mockup/web/js/pages/reportLibrary.js`, `mockup/web/js/reportLibraryData.js`
- **Breadcrumb:** ⌂ Report Library

## Page

```text
div.content
  div.page
    div.page-header
      div
        h1 "Report Library"
        p "BI Publisher reports, shared by every pod."
      div.page-actions
        button.btn [data-act="addManual"] "+ Add by path"
        button.btn.btn-primary [data-act="browse"] "Browse BI catalog"
    div.stat-grid
      div.stat-card
        h3 "Reports"
        div.val "8"
      … 3 more div.stat-card
    div.cloud-toolbar
      input [placeholder="Filter by name, path or column…"]
      div.view-toggle.rl-cats [aria-label="Category" role="group"]
        button.view-opt.active [data-act="setCategory" aria-pressed="true"] "All"
          span.rl-cat-n "8"
        button.view-opt [data-act="setCategory" aria-pressed="false"] "Configuration"
          span.rl-cat-n "3"
        button.view-opt [data-act="setCategory" aria-pressed="false"] "Common Lookup and ValueSets"
          span.rl-cat-n "3"
        button.view-opt [data-act="setCategory" aria-pressed="false"] "Mandatory Fields"
          span.rl-cat-n "2"
    div.panel
      div.table-wrap
        table.table
          thead
            tr
              th "Report"
              th "Type"
              th "Parameters"
              th "Columns"
              th "Format"
              th "Last run"
              th
          tbody
            tr
              td
                div.rl-name "Worker Delta Extract"
                div.rl-path.mono "/Custom/Charlie/HDL Validation/Worker Delta Extract.xdo"
              td
                span.rl-type.is-validation "Configuration"
              td "3"
                span.dim "· 2 asked at run time"
              td "5"
              td
                span.badge "CSV"
              td
                a.rl-run-link [title="See every run" data-act="history"]
                  span.pill.success "Succeeded"
                    span.pill-dot
                  span.dim "2 hrs ago"
              td.right
                div.rl-actions
                  button.btn.btn-sm.btn-primary [data-act="run"] "Run"
                  button.btn.btn-sm [data-act="edit"] "Configure"
                  button.btn.btn-sm.btn-danger [aria-label="Delete Worker Delta Extract" data-act="remove"] "✕"
            … 7 more tr
            tr.rl-no-match  (hidden at this width)
      div.tab-note "Mockup: the catalog, parameter lookup and report runs are simulated, and the library rese…"
```

## Dialog: Add by path

Opened by: `+ Add by path`

```text
div.modal-box
  div.modal-head
    h2 "Add report"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.segmented
      div.seg-item.active [data-act="tab"] "Details"
      div.seg-item [data-act="tab"] "Parameters (0)"
      … 2 more div.seg-item
    div.form-grid
      div.form-field
        label [for="rp_name"] "Report name"
        input [placeholder="Worker Delta Extract"]
      … 2 more div.form-field
      div.form-field.full
        label [for="rp_path"] "Report path in the BI catalog"
        input.mono [placeholder="/Custom/Charlie/HDL Validation/Worker Delta Extract.xdo"]
        span.field-hint "The absolute path below , ending in . The same path is used on every pod; which pod a rep…"
          i "Shared Folders"
          span.mono ".xdo"
      … 2 more div.form-field.full
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="save"] "Add to library"
```

## Dialog: Browse BI catalog

Opened by: `Browse BI catalog`

```text
div.modal-box
  div.modal-head
    h2 "Browse BI catalog"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.form-field
      label [for="rb_pod"] "Browse the catalog on"
      select [data-act="pod"]
        option "ACME-PROD — https://acme.fa.oraclecloud.com"
        option "ACME-UAT — https://acme-uat.fa.oraclecloud.com"
        option "ACME-DEV1 — https://acme-dev1.fa.oraclecloud.com"
        … 3 more option
    div.empty-note "Connecting to ACME-PROD and reading the catalog…"
  div.modal-foot
    span.dim
    button.btn "Close"
```

## Dialog: Configure

Opened by: `Configure`

```text
div.modal-box
  div.modal-head
    h2 "Configure Worker Delta Extract"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.segmented
      div.seg-item.active [data-act="tab"] "Details"
      div.seg-item [data-act="tab"] "Parameters (3)"
      … 2 more div.seg-item
    div.form-grid
      div.form-field
        label [for="rp_name"] "Report name"
        input [placeholder="Worker Delta Extract"]
      … 2 more div.form-field
      div.form-field.full
        label [for="rp_path"] "Report path in the BI catalog"
        input.mono [placeholder="/Custom/Charlie/HDL Validation/Worker Delta Extract.xdo"]
        span.field-hint "The absolute path below , ending in . The same path is used on every pod; which pod a rep…"
          i "Shared Folders"
          span.mono ".xdo"
      … 2 more div.form-field.full
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="save"] "Save"
```

## Dialog: Run

Opened by: `Run`

```text
div.modal-box
  div.modal-head
    h2 "Run Worker Delta Extract"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.rl-run-head
      div.rl-path.mono "/Custom/Charlie/HDL Validation/Worker Delta Extract.xdo · CSV"
      div.form-field
        label [for="run_pod"] "Run on"
        select [data-act="runPod"]
          option "ACME-PROD — https://acme.fa.oraclecloud.com"
          option "ACME-UAT — https://acme-uat.fa.oraclecloud.com"
          option "ACME-DEV1 — https://acme-dev1.fa.oraclecloud.com"
          … 3 more option
    div.form-grid
      div.form-field
        label [for="run_P_FROM_DATE"] "Changed since *"
          span.mono.dim "P_FROM_DATE"
        input [disabled]
        span.field-hint "Run date (SYSDATE) (SYSDATE-7)"
      … 2 more div.form-field
    a.rl-toggle [data-act="toggleRequest"] "Show the request sent to BI Publisher"
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="go"] "Run report"
```
