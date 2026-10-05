# The shell

The sidebar and the top bar, around every page.

- **Source:** `mockup/web/index.html`, `mockup/web/js/router.js`, `mockup/web/css/layout.css`

## Sidebar

```text
aside.sidebar
  div.brand
    div.brandmark "C"
    div
      div.brand-word "Charlie"
      small.brand-sub "HDL Validation Console"
  nav.nav
    a.nav-item.active [href="#/overview"] "Overview"
      span.nav-icon "▦"
    div.nav-group
      div.nav-group-label "Workspace"
      div.nav-group-items
        a.nav-item [href="#/workspaces"] "Workspaces"
          span.nav-icon "▣"
        … 3 more a.nav-item
    … 2 more div.nav-group
  button.dk-only.palette-btn [aria-label="Search pages, workspaces and components"] "Search"  (hidden at this width)
  div.sidebar-foot
    div.account
      div.avatar "A"
      div.account-meta
        span.account-name "admin"
        span.account-role "Administrator"
    label.switch-account
      span "Signed in as"
      select
        option "admin — Administrator"
        option "user — Analyst"
        option "Priya — Analyst"
        … 2 more option
```

## Top bar

```text
header.topbar
  div.topbar-left
    div.breadcrumb
      span.breadcrumb-home "⌂"
      b "Overview"
  div.topbar-actions
    span.role-chip.admin "Administrator"
    button.icon-btn [aria-label="Toggle color theme"] "🌙"
    button.icon-btn [title="Reseed demo data" aria-label="Reseed demo data"] "⟲"
    button.icon-btn [title="Hide navigation" aria-label="Hide navigation"] "☰"
```
