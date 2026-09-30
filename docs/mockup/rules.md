# Rule library

- **Mockup route:** `#/rules`, signed in as `admin`
- **Source:** `mockup/web/js/pages/rules.js`, `mockup/web/js/wizards/rule.js`
- **Breadcrumb:** ⌂ Rule library

## Page

```text
div.content
  div.page
    div.page-header
      div
        h1 "Rule library"
        p "Checks that run before data loads. Tested and approved before use."
          b "1 awaiting approval."
      div.page-actions
        select.tree-select [data-act="filter"]
          option "Everything"
          option "Common rules"
          option "Draft"
          … 8 more option
        button.btn.btn-primary [data-act="new"] "+ New rule"
    div.panel
      div.row-list
        div.row-item
          div.row-main
            div
              div.row-title "Person Number Required"
                span.pill.success "Approved"
                  span.pill-dot
              div.row-meta "Person number must always be present"
              … 1 more div.row-meta
          div.row-actions
            button.btn.btn-sm [data-act="describe"] "Edit"
            button.btn.btn-sm [data-act="inspect"] "SQL"
            button.btn.btn-sm.btn-danger [data-act="remove"] "Delete"
        … 12 more div.row-item
```

## Dialog: New rule

Opened by: `+ New rule`

```text
div.modal-box
  div.modal-head
    h2 "New rule"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.wizard-steps
      div.wizard-step.active
        div.bar
        span.wizard-step-label "Rule"
      div.wizard-step
        div.bar
        span.wizard-step-label "Logic"
      … 1 more div.wizard-step
    div.form-grid
      div.form-field.full
        label [for="rb_name"] "Rule name"
        input [placeholder="Person number required"]
      … 2 more div.form-field.full
      div.form-field
        label [for="rb_module"] "Module"
        select [data-act="pickModule"]
          option "Core HR"
          option "Absence"
          option "Payroll"
          … 1 more option
      … 1 more div.form-field
      div.form-field.full
        label [for="rb_component"] "Component"
        select [data-act="pickComponent"]
          option "PersonName"
          option "Work Relationship"
          option "Work Terms"
          … 3 more option
        span.field-hint "The component decides which table and columns the rule can use."
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="next"] "Next"
```

## Dialog: A rule’s SQL

Opened by: `SQL`

```text
div.modal-box
  div.modal-head
    h2 "Person Number Required"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    p.pick-intro "Module › Worker › Component — Person number must always be present"
      b "Core HR"
      … 1 more b
    div.code-block "SELECT line_number, person_number FROM stg_person_name WHERE person_number IS NULL OR btr…"
  div.modal-foot
    button.btn.btn-primary "Close"
```

## Dialog: Edit rule

Opened by: `Edit`

```text
div.modal-box
  div.modal-head
    h2 "Edit Person Number Required"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.wizard-steps
      div.wizard-step.active
        div.bar
        span.wizard-step-label "Rule"
      div.wizard-step
        div.bar
        span.wizard-step-label "Logic"
      … 1 more div.wizard-step
    div.form-grid
      div.form-field.full
        label [for="rb_name"] "Rule name"
        input [placeholder="Person number required"]
      … 2 more div.form-field.full
      div.form-field
        label [for="rb_module"] "Module"
        select [data-act="pickModule" disabled]
          option "Core HR"
          option "Absence"
          option "Payroll"
          … 1 more option
      … 1 more div.form-field
      div.form-field.full
        label [for="rb_component"] "Component"
        select [data-act="pickComponent" disabled]
          option "PersonName"
          option "Work Relationship"
          option "Work Terms"
          … 3 more option
        span.field-hint "The component decides which table and columns the rule can use."
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="next"] "Next"
```
