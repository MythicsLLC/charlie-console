# HDL Library

> **The console's page has since been rebuilt and no longer clones this one.**
> The mockup lists a module's components flat, which cannot show a component
> nested inside another - and Oracle's own Worker is a hierarchy (a Work
> Relationship holds Work Terms, which hold an Assignment). The console now
> draws the catalog as one tree; see `apps/web/src/pages/HdlLibraryPage.tsx`.
> This page stays as the record of what the mockup does.

- **Mockup route:** `#/hdlLibrary`, signed in as `admin`
- **Source:** `mockup/web/js/pages/hdlLibrary.js`, `mockup/web/js/hdlLibraryData.js`
- **Breadcrumb:** ⌂ HDL Library

## Page

```text
div.content
  div.page
    div.page-header
      div
        h1 "HDL Library"
        p "Modules, business objects and components, with their golden templates."
      div.page-actions
        button.btn.btn-primary [data-act="addModule"] "+ Add module"
    div.cloud-toolbar
      input [placeholder="Filter by component, business object, module…"]
      span.count "15 components"
    div.panel.catalog-module-section
      div.catalog-module-section-head
        span.drag-handle [title="Drag to reorder"] "⠿"
        button.catalog-module-toggle [data-act="toggleModule"]
          span.tree-caret "⌄"
          span.catalog-module-section-title "Core HR"
          span.dim "2 business objects"
        div.row-actions
          button.btn.btn-sm.btn-primary [data-act="addBo"] "+ Add BO"
          button.icon-btn.icon-btn-sm [title="Edit Core HR" aria-label="Edit Core HR" data-act="editModule"] "✎"
          button.icon-btn.icon-btn-sm [title="Delete Core HR" aria-label="Delete Core HR" data-act="deleteModule"] "✕"
      div.catalog-module-section-body
        div.panel.catalog-bo-panel
          div.catalog-module-head
            span.drag-handle [title="Drag to reorder within its module"] "⠿"
            button.catalog-toggle [data-act="toggleBo"]
              span.tree-caret "⌄"
              span.catalog-module-title "Worker"
              span.dim "6 components"
            div.row-actions
              button.btn.btn-sm.btn-primary [data-act="addComponent"] "+ Add Component"
              button.icon-btn.icon-btn-sm [title="Edit Worker" aria-label="Edit Worker" data-act="editBo"] "✎"
              button.icon-btn.icon-btn-sm [title="Delete Worker" aria-label="Delete Worker" data-act="deleteBo"] "✕"
          div.catalog-grid
            div.catalog-card
              div.catalog-card-head
                div.catalog-card-title "PersonName"
                  span.drag-handle [title="Drag to reorder, or onto another component to nest it"] "⠿"
                div.row-actions
                  button.icon-btn.icon-btn-sm [title="Edit PersonName" aria-label="Edit PersonName" data-act="editComponent"] "✎"
                  button.icon-btn.icon-btn-sm [title="Delete PersonName" aria-label="Delete PersonName" data-act="deleteComponent"] "✕"
              div.catalog-card-template
                span.template-dot
                span.dim "No template yet"
              div.catalog-card-usage [title="Workspace: ACME UAT Migration
Workspace: ACME Prod Cutover
…"] "Used in 2 workspaces · 3 rules"
              div.catalog-card-foot
                button.btn.btn-sm.btn-tint [data-act="addTemplate"] "+ Add template file"
              button.btn.btn-sm.catalog-card-subbtn [data-act="addSubComponent"] "+ Add Component"
            … 5 more div.catalog-card
        … 1 more div.catalog-bo-panel.panel
    … 3 more div.catalog-module-section.panel
```

## Dialog: Add module

Opened by: `+ Add module`

```text
div.modal-box
  div.modal-head
    h2 "Add module"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.form-field
      label [for="cat_name"] "Module name"
      input [placeholder="Compensation"]
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="save"] "Add module"
```

## Dialog: Add BO

Opened by: `+ Add BO`

```text
div.modal-box
  div.modal-head
    h2 "Add business object — Core HR"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.form-field
      label [for="cat_name"] "Business object name"
      input [placeholder="Benefits Enrollment"]
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="save"] "Add"
```

## Dialog: Add Component

Opened by: `+ Add Component`

```text
div.modal-box
  div.modal-head
    h2 "Add component — Worker"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.form-field
      label [for="cat_name"] "Component name"
      input [placeholder="BenefitElection"]
    … 2 more div.form-field
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="save"] "Add"
```

## Dialog: Add template file

Opened by: `+ Add template file`

```text
div.modal-box
  div.modal-head
    h2 "Upload .dat template — PersonName"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    p.pick-intro "Its attributes become 's golden template. A whole business-object file works too."
      b "PersonName"
    div.excel-strip
      span.excel-icon "📄"
      div
        b ".dat file"
        div.dim "No file selected"
      button.btn.btn-sm [data-act="choose"] "Choose file"
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="upload" disabled] "Save template"
```
