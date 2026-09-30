# AI assistant

- **Mockup route:** `#/models`, signed in as `admin`
- **Source:** `mockup/web/js/pages/models.js`
- **Breadcrumb:** ⌂ AI assistant

## Page

```text
div.content
  div.page
    div.page-header
      div
        h1 "AI assistant"
        p "Turns plain English into verified SQL."
    div.panel
      div.panel-header
        div
          h2 "Status"
          p "No ANTHROPIC_API_KEY found. An `ant auth login` profile also works; otherwise the local h…"
        span.pill.success "Claude available"
          span.pill-dot
      div.table-wrap
        table.table
          thead
            tr
              th "Needs"
              th "State"
              th "How to get it"
          tbody
            tr
              td
                b "anthropic SDK"
              td "Installed"
              td.mono.dim "pip3 install anthropic"
            … 1 more tr
    … 1 more div.panel
```
