# Audit

- **Mockup route:** `#/cloudUpload`, signed in as `admin`
- **Source:** `mockup/web/js/pages/cloudUpload.js`, `mockup/web/js/views/pushStatus.js`
- **Breadcrumb:** ⌂ Audit

## Page

```text
div.content
  div.page
    div.page-header
      div
        h1 "Audit"
        p "Every push to a pod, and how it went."
    div.stat-grid
      div.stat-card
        h3 "Pushes"
        div.val "5"
      … 3 more div.stat-card
    div.cloud-toolbar
      input [placeholder="Filter by file, business object, pod, person or request ID…"]
      div.view-toggle [aria-label="Status" role="group"]
        button.view-opt.active [data-act="filterStatus" aria-pressed="true"] "All"
        button.view-opt [data-act="filterStatus" aria-pressed="false"] "In progress"
        button.view-opt [data-act="filterStatus" aria-pressed="false"] "Succeeded"
        button.view-opt [data-act="filterStatus" aria-pressed="false"] "With errors"
        button.view-opt [data-act="filterStatus" aria-pressed="false"] "Failed"
    div.panel
      div.table-wrap
        table.table.audit-table
          thead
            tr
              th "File"
              th "Business object"
              th "Workspace"
              th "Pod"
              th "Pushed by"
              th "Started"
              th "Took"
              th "Result"
              th
          tbody
            tr.audit-row [data-act="openUpload"]
              td
                div.mono.audit-file "Organization.dat"
                div.dim.audit-id "#5 · Request 300100080599833"
              td
                div "Organization"
                div.dim "Core HR"
              td "Stark Sandbox"
              td
                span.pod-chip "STARK-DEV1"
              td "user"
              td
                div.mono.job-stamp "30 Sep 2026, 11:44:53"
                div.dim.job-rel "2 hrs ago"
              td.dim "22 s"
              td
                span.pill.success "Succeeded"
                  span.pill-dot
                div.dim.audit-result "48 loaded"
              td.audit-chev "›"
            … 4 more tr.audit-row
            tr.audit-no-match  (hidden at this width)
```

## Dialog: An upload

Opened by: `css=tr.audit-row`

```text
div.modal-box.modal-large
  div.modal-head
    h2 "Upload #5"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.push-panel
      div.push-summary
        div.push-summary-main
          div.push-file
            span.mono "Organization.dat"
            span.pill.success "Succeeded"
              span.pill-dot
          div.push-where "Core HR › Organization → · pushed by user 2 hrs ago · took 22 s"
            b "STARK-DEV1"
        dl.push-ids
          div
            dt "Content ID"
            dd.mono "UCMFA80599833"
          … 1 more div
      div.push-meters
        div.push-meter
          div.push-meter-top
            span "Imported"
            b "48"
              span "/ 48"
          div.push-bar
            i
        … 2 more div.push-meter
      section
        h4.push-h "What's happening"
        ol.push-steps
          li.push-step.is-done
            span.push-step-mark "✓"
            div.push-step-text
              div.push-step-top
                b "Build the .dat file"
                span.push-side "Charlie"
                span.push-step-time "11:44:54"
              div.push-step-detail "Organization.dat · 2 components · 50 lines · 8 KB"
          … 4 more li.is-done.push-step
      div.push-foot
        span.push-note "Simulated instance — nothing is sent to a real pod in this mockup."
        a.push-log-link [href="#/logs/5"] "View API log ›"
  div.modal-foot
    button.btn.btn-primary "Close"
```
