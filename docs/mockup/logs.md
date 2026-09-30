# Logs

- **Mockup route:** `#/logs`, signed in as `admin`
- **Source:** `mockup/web/js/pages/logs.js`
- **Breadcrumb:** ⌂ Logs

## Page

```text
div.content
  div.page
    div.page-header
      div
        h1 "Logs"
        p "Every call made to your pods' instances."
    div.cloud-toolbar
      input [placeholder="Filter by file, pod, endpoint or response…"]
      div.view-toggle [aria-label="Method" role="group"]
        button.view-opt.active [data-act="setMethod" aria-pressed="true"] "All calls"
        button.view-opt [data-act="setMethod" aria-pressed="false"] "POST"
        button.view-opt [data-act="setMethod" aria-pressed="false"] "GET"
      button.view-opt.log-errors [data-act="toggleErrors" aria-pressed="false"] "Errors only"
    div.panel
      div.table-wrap
        table.table.log-table
          thead
            tr
              th "Time"
              th "Upload"
              th "Pod"
              th "Method"
              th "Endpoint"
              th "Status"
              th "Response"
          tbody
            tr.log-row [data-act="openUpload"]
              td.mono.log-time "30 Sep 2026, 11:45:14"
              td
                div.mono.log-file "Organization.dat"
                div.dim.log-sub "#5 · Organization"
              td
                span.pod-chip "STARK-DEV1"
              td
                span.log-method.is-get "GET"
              td.mono.log-path [title="/hcmRestApi/resources/11.13.18.05/dataLoadDataSets/30010008…"] "/dataLoadDataSets/300100080599833"
              td
                span.log-status.is-ok "200"
              td.log-summary "DataSetStatusCode ORA_SUCCESS · LoadSuccessCount 48 · LoadErrorCount 0"
            … 49 more tr.log-row
            tr.log-no-match  (hidden at this width)
      div.table-foot
        span.dim "50 calls · newest first"
```
