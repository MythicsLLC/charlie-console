# My workspaces (analyst)

- **Mockup route:** `#/workspaces`, signed in as `user`
- **Source:** `mockup/web/js/pages/workspaces.js`
- **Breadcrumb:** ⌂ My workspaces

## Page

```text
div.content
  div.page
    div.page-header
      div
        h1 "My workspaces"
        p "Open one to start working."
    div.panel
      div.row-list
        div.row-item
          div.row-main
            div
              div.row-title "ACME UAT Migration"
                span.pod-chip "ACME-UAT"
              div.row-meta "ACME Corporation · UAT · 7 components · 5 rules"
          div.row-actions
            button.btn.btn-sm [data-act="structure"] "Structure"
            a.btn.btn-sm.btn-primary [href="#/workspaces/1"] "Open"
        … 1 more div.row-item
```
