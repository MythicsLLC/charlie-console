# Pods

- **Mockup route:** `#/pods`, signed in as `admin`
- **Source:** `mockup/web/js/pages/pods.js`, `mockup/web/js/ui/miscSetup.js`
- **Breadcrumb:** ⌂ Pods

## Page

```text
div.content
  div.page
    div.page-header
      div
        h1 "Pods"
        p "Customer environments, and the reference data pulled from each."
      div.page-actions
        button.btn.btn-primary [data-act="add"] "+ Add pod"
    div.pod-list
      article.pod-card
        header.pod-head
          div.pod-id
            h2.pod-name "ACME-PROD"
            span.badge "Production"
            span.dim "ACME Corporation"
          div.pod-tools
            span.pill.success "Connected"
              span.pill-dot
            button.btn.btn-sm [data-act="test"] "Test"
            button.btn.btn-sm [data-act="edit"] "Edit"
            button.btn.btn-sm.btn-danger [data-act="remove"] "Delete"
        div.pod-meta
          span.mono "https://acme.fa.oraclecloud.com"
          span "SVC_HDL_PROD"
          span "1 workspace"
          span "Checked 2 hrs ago"
        div.ref-grid
          div.ref-tile
            div.ref-head
              span.ref-label "Common Lookup and ValueSets"
            div.ref-meta "Not loaded yet"
            button.btn.btn-sm.btn-primary [data-act="loadRef"] "Load Common Lookup and ValueSets"
          … 3 more div.ref-tile
      … 5 more article.pod-card
```

## Dialog: Add pod

Opened by: `+ Add pod`

```text
div.modal-box
  div.modal-head
    h2 "Add pod"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.form-grid
      div.form-field
        label [for="pod_name"] "Pod code"
        input [placeholder="ACME-UAT"]
      … 1 more div.form-field
      div.form-field.full
        label [for="pod_customer"] "Customer"
        input [placeholder="ACME Corporation"]
      … 3 more div.form-field.full
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="save"] "Add pod"
```

## Dialog: Edit pod

Opened by: `Edit`

```text
div.modal-box
  div.modal-head
    h2 "Edit ACME-PROD"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.form-grid
      div.form-field
        label [for="pod_name"] "Pod code"
        input [placeholder="ACME-UAT"]
      … 1 more div.form-field
      div.form-field.full
        label [for="pod_customer"] "Customer"
        input [placeholder="ACME Corporation"]
      … 3 more div.form-field.full
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="save"] "Save"
```

## Dialog: Miscellaneous setup

Opened by: `Miscellaneous setup`

```text
div.modal-box
  div.modal-head
    h2 "Miscellaneous setup — ACME-PROD"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.ms-pod
      div.row-title
        b "ACME-PROD"
        span.badge "Production"
        span.dim "ACME Corporation"
      span.field-hint "Nothing saved for this pod yet."
    div.wizard-steps
      button.wizard-step.active [data-act="goStep"]
        div.bar
        span.wizard-step-label "1. Action codes"
      button.wizard-step [data-act="goStep"]
        div.bar
        span.wizard-step-label "2. Status mapping"
    p.pick-intro "Enter the action codes your instance uses for each event. Separate several codes with com…"
    div.form-grid
      div.form-field
        label [for="ms_hire"] "Hire"
        input [placeholder="HIRE"]
      … 3 more div.form-field
  div.modal-foot
    span.ms-io
      button.btn.btn-sm [data-act="exportJson"] "Export JSON"
      button.btn.btn-sm [data-act="importJson"] "Import JSON"
    button.btn "Cancel"
    button.btn.btn-primary [data-act="next"] "Next →"
```

## Dialog: Load Common Lookup and ValueSets

Opened by: `Load Common Lookup and ValueSets`

```text
div.modal-box
  div.modal-head
    h2 "Load Common Lookup and ValueSets — ACME-PROD"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    p.pick-intro "Pick a report to run on . Its results replace this pod's Common Lookup and ValueSets."
      b "ACME-PROD"
    div.load-list
      label.load-opt
        input [type="radio" data-act="pick"]
        span.load-opt-text
          b "Lookup Codes Extract"
          span.mono "/Custom/Charlie/Lookups/Lookup Codes Extract.xdo"
          span.dim "Lookup codes and meanings for a lookup type. Asks for Lookup type at run time; left blank…"
        span.load-opt-meta "Succeeded · 5 hrs ago"
      label.load-opt.is-picked
        input [type="radio" data-act="pick"]
        span.load-opt-text
          b "Lookup Types Extract"
          span.mono "/Custom/Charlie/Lookups/Lookup Types Extract.xdo"
          span.dim "Every lookup type an HDL load can reference, with who owns it."
        span.load-opt-meta "Succeeded · 5 hrs ago"
      label.load-opt
        input [type="radio" data-act="pick"]
        span.load-opt-text
          b "Legislative Data Groups"
          span.mono "/Custom/Charlie/Lookups/Legislative Data Groups.xdo"
          span.dim "Every legislative data group on the instance."
        span.load-opt-meta "Never run"
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="run"] "Run Lookup Types Extract"
```
