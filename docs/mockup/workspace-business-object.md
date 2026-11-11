# Workspace: the business-object screen

- **Mockup route:** `#/workspaces/1`, signed in as `admin`
- **Source:** `mockup/web/js/views/workspaceDetail.js`, `mockup/web/js/views/boScreen.js`, `mockup/web/js/views/bundle.js`, `mockup/web/js/views/pushStatus.js`
- **Breadcrumb:** ⌂ ACME UAT Migration › Core HR › Worker

## Page

```text
div.content
  div.page.fill
    div.workspace-grid
      aside.tree-panel
        button.icon-btn.icon-btn-sm.tree-toggle [title="Hide HDL structure" aria-label="Hide HDL structure" data-act="toggleTree"] "«"
        div.tree-context "ACME UAT Migration"
        div.tree-pod
          span.pod-chip "ACME-UAT"
          span "UAT"
        a.tree-switch [href="#/workspaces"] "‹ All workspaces"
        div.tree-head "HDL structure"
          a.tree-edit [data-act="editStructure"] "edit"
        div
          div.tree-node [data-act="pickModule"]
            span.tree-caret "⌄"
            b "Core HR"
          div.tree-indent
            div.tree-node.active [title="Open Worker: .dat files and cloud upload" data-act="pickBo"]
              span.tree-caret "⌄"
              b.tree-node-label "Worker"
              span.tree-bo-progress [title="0 of 4 mandatory components validated (for reference only —…"] "0/4"
            div.tree-indent
              div.tree-node [data-act="pickComponent"]
                span
                span.tree-node-label "PersonName"
                span.tree-req-mark [title="Mandatory component — not validated yet"] "*"
                span.jr-ring [title="2 of 9 steps done"]
              … 3 more div.tree-node
            div.tree-node [title="Open Organization: .dat files and cloud upload" data-act="pickBo"]
              span.tree-caret "›"
              b.tree-node-label "Organization"
              span.tree-bo-progress [title="0 of 2 mandatory components validated (for reference only —…"] "0/2"
          div.tree-node [data-act="pickModule"]
            span.tree-caret "›"
            b "Absence"
      div.detail-pane.bo-pane
        div.bo-screen
          header.bo-hero
            div.bo-hero-text
              div.bo-kicker "Core HR · Business object"
              h1 "Worker"
              div.bo-facts
                span "components"
                  b "4"
                span "mandatory validated"
                  b "0/4"
                span "ready for the cloud"
                  b "0"
          section.bo-cards [aria-label="Worker actions"]
            article.bo-card
              div.bo-card-top
                div.bo-card-icon.is-green "▦"
              h3.bo-card-title "Upload Customer Data"
              p.bo-card-body "One workbook for all of Worker, with a sheet per component."
              div.bo-card-status
                span.pill "No workbook yet"
              div.bo-card-actions
                button.btn [data-act="uploadBo"] "Upload Excel…"
            article.bo-card.is-featured
              div.bo-card-top
                div.bo-card-icon.is-accent "⇪"
                button.btn.btn-sm [title="Validate a component first" data-act="boDownloadHdl" disabled] "Download HDL file"
              h3.bo-card-title "Create DAT file"
              p.bo-card-body "Bundle validated components into one ."
                span.mono "Worker.dat"
              div.bo-card-status "0 of 4 components validated"
                span.bo-meter
                  i
              div.bo-card-actions
                button.btn.btn-primary [data-act="bundleBo"] "Generate HDL"
            article.bo-card
              div.bo-card-top
                div.bo-card-icon "☁"
              h3.bo-card-title "Push to cloud"
              p.bo-card-body "Last pushed by admin 5 hrs ago: 48 loaded."
              div.bo-card-status
                span.pill.success "Succeeded"
                  span.pill-dot
                span.mono "Worker.dat"
              div.bo-card-actions
                button.btn [data-act="openPush"] "Load to Cloud"
          section.bo-comps.panel
            div.panel-header
              div
                h2 "Components"
                p "Open one to see its steps."
            div.bo-comp-list
              button.bo-comp [data-act="pickComponent"]
                span.bo-comp-name "PersonName"
                  span.bo-req [title="Mandatory"] "*"
                span.bo-comp-progress
                  span.bo-meter
                    i
                  span "2 of 9 steps"
                span.pill "In progress"
                span.bo-comp-chev "›"
              button.bo-comp [data-act="pickComponent"]
                span.bo-comp-name "Work Relationship"
                  span.bo-req [title="Mandatory"] "*"
                span.bo-comp-progress
                  span.bo-meter
                    i
                  span "1 of 9 steps"
                span.pill "In progress"
                span.bo-comp-chev "›"
              button.bo-comp [data-act="pickComponent"]
                span.bo-comp-name "Assignment"
                  span.bo-req [title="Mandatory"] "*"
                span.bo-comp-progress
                  span.bo-meter
                    i
                  span "0 of 9 steps"
                span.pill "In progress"
                span.bo-comp-chev "›"
              button.bo-comp [data-act="pickComponent"]
                span.bo-comp-name "National Identifier"
                  span.bo-req [title="Mandatory"] "*"
                span.bo-comp-progress
                  span.bo-meter
                    i
                  span "1 of 9 steps"
                span.pill "In progress"
                span.bo-comp-chev "›"
```

## Dialog: Upload Customer Data

Opened by: `Upload Excel…`

```text
div.modal-box
  div.modal-head
    h2 "Upload Customer Data — Worker"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    p.pick-intro "One workbook for all of , with a sheet per component."
      b "Worker"
    div.excel-strip
      span.excel-icon "🗂"
      div
        b "Excel workbook"
        div.dim "No file selected"
      button.btn.btn-sm [data-act="chooseFile"] "Choose file"
    div.excel-sheets
      div.excel-sheets-head
        span "Sheet"
        span "Loads"
        span
      div.excel-sheet
        span.mono "PersonName"
        span "PersonName"
        span.pill "Not yet"
      … 3 more div.excel-sheet
  div.modal-foot
    button.btn "Cancel"
    button.btn.btn-primary [data-act="upload" disabled] "Upload workbook"
```

## Dialog: Create DAT file

Opened by: `Generate HDL`

```text
div.modal-box
  div.modal-head
    h2 "Create DAT file — Worker"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    div.bundle-intro
      p.pick-intro "Pick the validated components of to bundle into one file."
        b "Worker"
      button.btn.btn-sm [data-act="download" disabled] "Download HDL file"
    div.jr-blocked "None of Worker's components has passed Validate. Validate at least one, then come back he…"
      b "Nothing to bundle yet."
    div.bundle-list
      label.bundle-head
        input.checkbox [aria-label="Select every validated component" type="checkbox" data-act="pickAll" disabled]
        span "0 of 4 components validated"
        span.bundle-count "0 selected"
      label.bundle-row.is-disabled
        input.checkbox [type="checkbox" data-act="pick" disabled]
        span.bundle-name "PersonName"
        span.bundle-why "Not validated · 2 of 9 steps"
      label.bundle-row.is-disabled
        input.checkbox [type="checkbox" data-act="pick" disabled]
        span.bundle-name "Work Relationship"
        span.bundle-why "Not validated · 1 of 9 steps"
      label.bundle-row.is-disabled
        input.checkbox [type="checkbox" data-act="pick" disabled]
        span.bundle-name "Assignment"
        span.bundle-why "Not validated · 0 of 9 steps"
      label.bundle-row.is-disabled
        input.checkbox [type="checkbox" data-act="pick" disabled]
        span.bundle-name "National Identifier"
        span.bundle-why "Not validated · 1 of 9 steps"
    div.bundle-file.is-empty
      span.bundle-file-icon "▤"
      div.bundle-file-text
        span.mono "Worker.dat"
        span.dim "Select at least one component"
      button.btn.btn-sm [data-act="togglePreview" disabled] "Preview"
  div.modal-foot
    button.btn.foot-left [data-act="download" disabled] "Download HDL file"
    button.btn "Cancel"
    button.btn.btn-primary [data-act="queue" disabled] "Generate HDL"
```

## Dialog: Push to cloud

Opened by: `Load to Cloud`

```text
div.modal-box.modal-large
  div.modal-head
    h2 "Push to cloud — Worker"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
    p.pick-intro "Push Worker to and follow each step."
      b "ACME-UAT"
    div.push-panel
      div.push-summary
        div.push-summary-main
          div.push-file
            span.mono "Worker.dat"
            span.pill.success "Succeeded"
              span.pill-dot
          div.push-where "Core HR › Worker → · pushed by admin 5 hrs ago · took 22 s"
            b "ACME-UAT"
        dl.push-ids
          div
            dt "Content ID"
            dd.mono "UCMFA09172850"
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
                span.push-step-time "08:14:54"
              div.push-step-detail "Worker.dat · 2 components · 50 lines · 8 KB"
          … 4 more li.is-done.push-step
      div.push-foot
        span.push-note "Simulated instance — nothing is sent to a real pod in this mockup."
    section.push-history
      h4.push-h "Pushes of Worker"
      div.push-history-list
        button.push-history-row.is-active [data-act="show"]
          span.pill.success "Succeeded"
            span.pill-dot
          span.mono "Worker.dat"
          span.dim "#3 · admin · 5 hrs ago"
          span.push-history-result "48 loaded"
  div.modal-foot
    a.btn.foot-left [href="#/cloudUpload"] "Open Audit"
    button.btn "Close"
    button.btn [title="Validate a component of Worker first" data-act="import-only" disabled] "Import only"
    button.btn.btn-primary [title="Validate a component of Worker first" data-act="start" disabled] "Import and load"
```

## Dialog: Edit structure (from the tree)

Opened by: `css=.tree-edit`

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
