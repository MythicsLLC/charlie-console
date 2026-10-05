# Users

- **Mockup route:** `#/users`, signed in as `admin`
- **Source:** `mockup/web/js/pages/users.js`
- **Breadcrumb:** ⌂ Users

## Page

```text
div.content
  div.page
    div.page-header
      div
        h1 "Users"
        p "Access is granted per workspace."
      div.page-actions
        button.btn.btn-primary [data-act="add"] "+ Add user"
    div.panel
      div.table-wrap
        table.table
          thead
            tr
              th "User"
              th "Role"
              th "Can open"
              th "Can load from"
              th
          tbody
            tr
              td
                b "admin"
              td "Administrator"
              td
                span.dim "every workspace"
              td
                span.dim "every pod"
              td.right
                button.btn.btn-sm [data-act="edit"] "Access"
                button.btn.btn-sm.btn-danger [data-act="remove"] "Delete"
            … 4 more tr
```

## Dialog: Add user

Opened by: `+ Add user`

```text
div.modal-box
  div.modal-head
    h2 "Add user"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.form-grid
      div.form-field
        label [for="u_name"] "Username"
        input [placeholder="new.analyst"]
      … 1 more div.form-field
    div.form-field
      label "Can open"
    div.row-list
      label.row-item
        div.row-main
          input.checkbox [type="checkbox"]
          div
            div.row-title "ACME UAT Migration"
            div.row-meta "ACME-UAT"
      label.row-item
        div.row-main
          input.checkbox [type="checkbox"]
          div
            div.row-title "ACME Prod Cutover"
            div.row-meta "ACME-PROD"
      label.row-item
        div.row-main
          input.checkbox [type="checkbox"]
          div
            div.row-title "Global Payroll Load"
            div.row-meta "GLOBAL-PROD"
      label.row-item
        div.row-main
          input.checkbox [type="checkbox"]
          div
            div.row-title "Stark Sandbox"
            div.row-meta "STARK-DEV1"
    div.form-field
      label "Can load lookups & mandatory fields from"
    div.row-list
      label.row-item
        div.row-main
          input.checkbox [type="checkbox"]
          div
            div.row-title "ACME-PROD"
              span.badge "Production"
            div.row-meta "ACME Corporation"
      label.row-item
        div.row-main
          input.checkbox [type="checkbox"]
          div
            div.row-title "ACME-UAT"
              span.badge "UAT"
            div.row-meta "ACME Corporation"
      label.row-item
        div.row-main
          input.checkbox [type="checkbox"]
          div
            div.row-title "ACME-DEV1"
              span.badge "Development"
            div.row-meta "ACME Corporation"
      label.row-item
        div.row-main
          input.checkbox [type="checkbox"]
          div
            div.row-title "GLOBAL-PROD"
              span.badge "Production"
            div.row-meta "Global Corp"
      label.row-item
        div.row-main
          input.checkbox [type="checkbox"]
          div
            div.row-title "MERC-UAT"
              span.badge "UAT"
            div.row-meta "Mercedes"
      label.row-item
        div.row-main
          input.checkbox [type="checkbox"]
          div
            div.row-title "STARK-DEV1"
              span.badge "Development"
            div.row-meta "Stark Industries"
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="save"] "Add user"
```

## Dialog: Access

Opened by: `Access`

```text
div.modal-box
  div.modal-head
    h2 "admin — access"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    p.pick-intro "is an administrator and can open every workspace."
      b "admin"
  div.modal-foot
    button.btn.btn-primary "Close"
```
