# Workspaces

- **Mockup route:** `#/workspaces`, signed in as `admin`
- **Source:** `mockup/web/js/pages/workspaces.js`, `mockup/web/js/wizards/workspace.js`, `mockup/web/js/wizards/structure.js`
- **Breadcrumb:** ⌂ Workspaces

## Page

```text
div.content
  div.page
    div.page-header
      div
        h1 "Workspaces"
        p "Each pairs a pod with part of the HDL catalog."
      div.page-actions
        button.btn.btn-primary [data-act="new"] "+ New workspace"
    div.panel
      div.row-list
        div.row-item
          div.row-main
            div
              div.row-title "ACME UAT Migration"
                span.pod-chip "ACME-UAT"
              div.row-meta "ACME Corporation · UAT · 7 components · 5 rules"
          div.row-actions
            button.btn.btn-sm [data-act="structure"] "Edit structure"
            button.btn.btn-sm [data-act="clone"] "Clone"
            a.btn.btn-sm.btn-primary [href="#/workspaces/1"] "Open"
            button.btn.btn-sm.btn-danger [data-act="remove"] "Delete"
        … 3 more div.row-item
```

## Dialog: New workspace

Opened by: `+ New workspace`

```text
div.modal-box
  div.modal-head
    h2 "New HDL workspace"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.wizard-steps
      div.wizard-step.active
        div.bar
        span.wizard-step-label "Details"
      div.wizard-step
        div.bar
        span.wizard-step-label "HDL structure"
      … 2 more div.wizard-step
    div.form-grid
      div.form-field.full
        label [for="wsb_name"] "Workspace name"
        input [placeholder="ACME UAT Migration"]
      … 1 more div.form-field.full
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="next"] "Next"
```

## Dialog: Edit structure

Opened by: `Edit structure`

```text
div.modal-box
  div.modal-head
    h2 "ACME UAT Migration — structure"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    p.pick-intro "What carries. Tick to add, untick to remove."
      b "ACME UAT Migration"
      … 1 more b
    div.assist
      div.form-field.full
        label [for="st_copy"] "Take components from another workspace"
        select [data-act="copyFrom"]
          option "Choose a workspace…"
          option "ACME Prod Cutover"
          option "Global Payroll Load"
          … 1 more option
      span.field-hint "Only components this workspace does not already carry are offered — copying adds, it neve…"
    div
      div.pick-group
        div.pick-head
          input.checkbox [type="checkbox" data-act="toggleModule"]
          span "Core HR"
          span.count-chip "6/9"
        div.pick-body
          div.pick-bo-head
            input.checkbox [type="checkbox" data-act="toggleBo"]
            span "Worker"
          div.pick-comps
            label.pick-comp
              input.checkbox [type="checkbox" data-act="toggleComponent"]
              span "PersonName"
            label.pick-comp
              input.checkbox [type="checkbox" data-act="toggleComponent"]
              span "Work Relationship"
            label.pick-comp
              input.checkbox [type="checkbox" data-act="toggleComponent"]
              span "Work Terms"
            label.pick-comp
              input.checkbox [type="checkbox" data-act="toggleComponent"]
              span "Assignment"
            label.pick-comp
              input.checkbox [type="checkbox" data-act="toggleComponent"]
              span "Contact Info"
            label.pick-comp
              input.checkbox [type="checkbox" data-act="toggleComponent"]
              span "National Identifier"
          div.pick-bo-head
            input.checkbox [type="checkbox" data-act="toggleBo"]
            span "Organization"
          div.pick-comps
            label.pick-comp
              input.checkbox [type="checkbox" data-act="toggleComponent"]
              span "Department"
            label.pick-comp
              input.checkbox [type="checkbox" data-act="toggleComponent"]
              span "Location"
            label.pick-comp
              input.checkbox [type="checkbox" data-act="toggleComponent"]
              span "Business Unit"
      … 3 more div.pick-group
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="save"] "Save structure"
```

## Dialog: Clone

Opened by: `Clone`

```text
div.modal-box
  div.modal-head
    h2 "Clone ACME UAT Migration"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.wizard-steps
      div.wizard-step.active
        div.bar
        span.wizard-step-label "Details"
      div.wizard-step
        div.bar
        span.wizard-step-label "HDL structure"
      … 2 more div.wizard-step
    div.form-grid
      div.form-field.full
        label [for="wsb_name"] "Workspace name"
        input [placeholder="ACME UAT Migration"]
      … 1 more div.form-field.full
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="next"] "Next"
```
