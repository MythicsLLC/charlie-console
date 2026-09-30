# Workspace: a component and its nine steps

- **Mockup route:** `#/workspaces/1`, signed in as `admin`
- **Source:** `mockup/web/js/views/journey/journey.js`, `mockup/web/js/views/journey/steps.js`, `mockup/web/js/views/journey/status.js`
- **Breadcrumb:** ⌂ ACME UAT Migration › Worker › PersonName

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
            div.tree-node [title="Open Worker: .dat files and cloud upload" data-act="pickBo"]
              span.tree-caret "⌄"
              b.tree-node-label "Worker"
              span.tree-bo-progress [title="0 of 4 mandatory components validated (for reference only —…"] "0/4"
            div.tree-indent
              div.tree-node.active [data-act="pickComponent"]
                span
                span.tree-node-label "PersonName"
                span.tree-req-mark [title="Mandatory component — not validated yet"] "*"
                span.jr-ring [title="2 of 9 steps done"]
              div.tree-node [data-act="pickComponent"]
                span
                span.tree-node-label "Work Relationship"
                span.tree-req-mark [title="Mandatory component — not validated yet"] "*"
                span.jr-ring [title="1 of 9 steps done"]
              … 2 more div.tree-node
            div.tree-node [title="Open Organization: .dat files and cloud upload" data-act="pickBo"]
              span.tree-caret "›"
              b.tree-node-label "Organization"
              span.tree-bo-progress [title="0 of 2 mandatory components validated (for reference only —…"] "0/2"
          div.tree-node [data-act="pickModule"]
            span.tree-caret "›"
            b "Absence"
      div.detail-pane
        div.panel.jr-top
          div.jr-title
            h1 "PersonName"
            p "Core HR › Worker"
          div.jr-stepper
            button.jr-step.is-todo.is-current.is-next [title="Customer Data upload" data-act="goStep"]
              span.jr-dot "1"
              span.jr-label "Customer Data"
            span.jr-line
            button.jr-step.is-todo [title="Attributes" data-act="goStep"]
              span.jr-dot "2"
              span.jr-label "Attributes"
            span.jr-line
            button.jr-step.is-todo [title="Source key mapping" data-act="goStep"]
              span.jr-dot "3"
              span.jr-label "Keys"
            span.jr-line
            button.jr-step.is-todo [title="Transformation Excel" data-act="goStep"]
              span.jr-dot "4"
              span.jr-label "Transform"
            span.jr-line
            button.jr-step.is-skipped [title="Oracle data" data-act="goStep"]
              span.jr-dot "–"
              span.jr-label "Oracle"
            span.jr-line.done
            button.jr-step.is-optional [title="Report mapping" data-act="goStep"]
              span.jr-dot "6"
              span.jr-label "Report map"
            span.jr-line
            button.jr-step.is-done [title="Rules" data-act="goStep"]
              span.jr-dot "✓"
              span.jr-label "Rules"
            span.jr-line.done
            button.jr-step.is-todo [title="Validate" data-act="goStep"]
              span.jr-dot "8"
              span.jr-label "Validate"
            span.jr-line
            button.jr-step.is-todo [title="Review .dat" data-act="goStep"]
              span.jr-dot "9"
              span.jr-label "Review"
          div.jr-compact  (hidden at this width)
        div.panel.jr-panel
          div.jr-body
            div.jr-head
              div
                h2 "Upload the Customer Data workbook"
                p "One workbook covers the whole business object. Upload it once."
              div.jr-status
                span.pill.accent "To do"
                span.dim "Upload the Customer Data workbook for this business object."
            div.panel-pad
              div.excel-strip
                span.excel-icon "🗂"
                div
                  b "Customer Data workbook"
                  div.dim "No file uploaded yet"
                button.btn.btn-sm.btn-primary [data-act="bulkUploadHere"] "Choose file"
          div.jr-foot
            span
            button.btn [data-act="nextStep"] "Next: Attributes →"
```

## Step 1: 1 Customer Data

```text
div.panel.jr-panel
  div.jr-body
    div.jr-head
      div
        h2 "Upload the Customer Data workbook"
        p "One workbook covers the whole business object. Upload it once."
      div.jr-status
        span.pill.accent "To do"
        span.dim "Upload the Customer Data workbook for this business object."
    div.panel-pad
      div.excel-strip
        span.excel-icon "🗂"
        div
          b "Customer Data workbook"
          div.dim "No file uploaded yet"
        button.btn.btn-sm.btn-primary [data-act="bulkUploadHere"] "Choose file"
  div.jr-foot
    span
    button.btn [data-act="nextStep"] "Next: Attributes →"
```

## Step 2: 2 Attributes

```text
div.panel.jr-panel
  div.jr-body
    div.jr-head
      div
        h2 "Check the attributes"
        p "Which columns load, which are required, and which identify a record."
      div.jr-status
        span.pill.accent "To do"
        span.dim "Check the attributes, then confirm."
    div.panel-header
      div
        h2 "PersonName attributes"
        p "10 attributes"
    div.table-wrap
      table.table
        thead
          tr
            th "Attribute"
            th "Type"
            th "Required"
            th "Key"
            th "Lookup"
            th "Transform"
            th "Include"
        tbody
          tr
            td.mono
              b "LegislationCode"
            td.dim "varchar"
            td
              span.switch.on [data-act="toggleAttr" role="switch"]
                i
            td
              span.switch [data-act="toggleAttr" role="switch"]
                i
            td
              button.tag.tag-btn [title="View lookup values" data-act="inspectLookup"] "legislation_code"
            td
              span.dim "–"
            td
              span.switch.on [data-act="toggleAttr" role="switch"]
                i
          … 9 more tr
    div.table-foot
      div.page-size "Rows per page"
        button.page-size-opt.active [data-act="setPageSize"] "10"
        button.page-size-opt [data-act="setPageSize"] "25"
        button.page-size-opt [data-act="setPageSize"] "50"
      div.dim "1–10 of 10"
    div.tab-note "How loads this component, saved per workspace."
      b "ACME UAT Migration"
    div.panel-pad
      div.hdl-action-row
        button.btn.btn-primary [data-act="confirmAttrs"] "Looks right"
  div.jr-foot
    button.btn [data-act="prevStep"] "← Back"
    button.btn [data-act="nextStep"] "Next: Source key mapping →"
```

## Step 3: 3 Keys

```text
div.panel.jr-panel
  div.jr-body
    div.jr-head
      div
        h2 "Map your source keys"
        p "Link the ID columns in your file to the attributes they fill."
      div.jr-status
        span.pill.accent "To do"
        span.dim "Map at least one attribute."
    div.panel-pad
      div.hdl-action-row
        button.btn.btn-primary [data-act="openSourceKeys"] "Open source keys editor"
  div.jr-foot
    button.btn [data-act="prevStep"] "← Back"
    button.btn [data-act="nextStep"] "Next: Transformation Excel →"
```

## Step 4: 4 Transform

```text
div.panel.jr-panel
  div.jr-body
    div.jr-head
      div
        h2 "Transform the customer Excel"
        p "Reshape your file to fit this component. Required."
      div.jr-status
        span.pill.accent "To do"
        span.dim "Transform the customer Excel (mandatory)."
    div.panel-pad
      div.excel-strip
        span.excel-icon "🗂"
        div
          b "Excel files"
          div.dim "Selected Excel:"
            span.mono "PersonName.xlsx"
        button.btn.btn-sm [data-act="stubAction"] "Choose file"
      div.hdl-action-row
        button.btn.btn-primary [data-act="transformExcel"] "Transform customer Excel"
  div.jr-foot
    button.btn [data-act="prevStep"] "← Back"
    button.btn [data-act="nextStep"] "Next: Oracle data →"
```

## Step 5: – Oracle

```text
div.panel.jr-panel
  div.jr-body
    div.jr-head
      div
        h2 "Fetch Oracle data"
        p "Compare your data with what Oracle already holds."
      div.jr-status
        span.pill "Skipped"
        span.dim "Not needed for PersonName."
    div.panel-pad
      div.hdl-action-row
        button.btn.btn-primary [data-act="fetchDeltaReport" disabled] "Fetch delta report"
        span.dim "Delta report is only available for the Assignment component. Nothing to do here."
  div.jr-foot
    button.btn [data-act="prevStep"] "← Back"
    button.btn.btn-primary [data-act="nextStep"] "Next: Report mapping →"
```

## Step 6: 6 Report map

```text
div.panel.jr-panel
  div.jr-body
    div.jr-head
      div
        h2 "Map report columns to attributes"
        p "Match a report's columns to this component's attributes."
      div.jr-status
        span.pill "Optional"
        span.dim "Optional. Map report columns to attributes."
    div.panel-pad
      div.rm-summary
        div.rm-summary-main
          div.rm-summary-title "No report mapped yet"
          div.dim "Map PersonName's 2 key attributes to a BI Publisher report's columns."
        button.btn.btn-primary [data-act="editReportMap"] "Map report columns"
  div.jr-foot
    button.btn [data-act="prevStep"] "← Back"
    button.btn [data-act="nextStep"] "Next: Rules →"
```

## Step 7: ✓ Rules

```text
div.panel.jr-panel
  div.jr-body
    div.jr-head
      div
        h2 "Verify the rules"
        p "Catch bad records before they reach Oracle. Optional."
      div.jr-status
        span.pill.success "Done"
        span.dim "4 active rules"
    div.panel-header
      div
        h2 "Rules"
        p "Checks applied to PersonName here."
      button.btn.btn-primary.btn-sm [data-act="addRules"] "+ Add rules"
    div.row-list
      div.row-item
        div.row-main
          input.checkbox [type="checkbox" data-act="toggleRule"]
          div
            div.row-title "Person Number Required"
            div.row-meta "Person number must always be present"
        div.row-actions
          button.btn.btn-sm [data-act="inspectRule"] "SQL"
          button.btn.btn-sm.btn-danger [data-act="detachRule"] "Remove"
      … 3 more div.row-item
  div.jr-foot
    button.btn [data-act="prevStep"] "← Back"
    button.btn.btn-primary [data-act="nextStep"] "Next: Validate →"
```

## Step 8: 8 Validate

```text
div.panel.jr-panel
  div.jr-body
    div.jr-head
      div
        h2 "Validate the data"
        p "Run every check, so problems show up here — not in Oracle."
      div.jr-status
        span.pill.accent "To do"
        span.dim "Run the validation checks."
    div.panel-pad
      div.jr-blocked
        b "Validate is waiting on:"
        ul
          li
            span "— Upload the Customer Data workbook for this business object."
              b "Customer Data upload"
            button.btn.btn-sm [data-act="goStep"] "Go to step"
          … 2 more li
      div.hdl-action-row
        button.btn.btn-primary [disabled] "Validate"
  div.jr-foot
    button.btn [data-act="prevStep"] "← Back"
    button.btn [data-act="nextStep"] "Next: Review .dat →"
```

## Step 9: 9 Review

```text
div.panel.jr-panel
  div.jr-body
    div.jr-head
      div
        h2 "Review the .dat file"
        p "This is what goes to Oracle. Check it, then confirm."
      div.jr-status
        span.pill.accent "To do"
        span.dim "Review the file, then confirm."
    div.panel-pad
      div.code-block "|PersonName|LegislationCode|NameType|PersonNumber|EffectiveStartDate|LastName|Suffix|Midd…"
        span.kw "METADATA"
        span.kw "MERGE"
        span.kw "MERGE"
        span.dim2 "-- 23 more records"
      div.hdl-action-row
        button.btn [data-act="downloadBoDat"] "Download .dat"
        button.btn.btn-primary [data-act="confirmDat"] "Looks good"
  div.jr-foot
    button.btn [data-act="prevStep"] "← Back"
    a.btn.btn-primary [href="#/cloudUpload"] "Open Upload to Cloud"
```
