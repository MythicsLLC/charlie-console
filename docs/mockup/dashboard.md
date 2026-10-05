# Upload dashboard

- **Mockup route:** `#/dashboard`, signed in as `acme.customer`
- **Source:** `mockup/web/js/pages/dashboard.js`
- **Breadcrumb:** ⌂ Upload dashboard

## Page

```text
div.content
  div.page
    div.dash
      header.dash-hero
        div.dash-hero-text
          div.dash-kicker "Good afternoon, ACME Corporation"
          h1 "2 of your last 3 loads went in cleanly, and one needs a look."
          div.dash-hero-meta
            span "3 pods: ACME-PROD, ACME-UAT, ACME-DEV1"
            span "Last load 5 hrs ago"
          div.dash-filter [aria-label="Show" role="group"]
            button.dash-chip.is-on [data-act="setPod" aria-pressed="true"] "All pods"
            button.dash-chip [data-act="setPod" aria-pressed="false"] "ACME-PROD"
            button.dash-chip [data-act="setPod" aria-pressed="false"] "ACME-UAT"
            button.dash-chip [data-act="setPod" aria-pressed="false"] "ACME-DEV1"
        div.dash-hero-ring [aria-label="67% of finished loads went in cleanly" role="img"]
          svg.dash-ring
            (draws: circle.dash-ring-track, circle.dash-ring-fill)
          div.dash-ring-label
            b
              span "66"
              i "%"
            span "landed cleanly"
      section.dash-kpis [aria-label="Totals"]
        div.dash-kpi
          span "Loads"
          b "3"
          small "3 this week"
        … 3 more div.dash-kpi
      div.dash-grid
        section.dash-card.dash-chart-card
          div.dash-card-head
            h2 "Loads per day"
            div.dash-range [aria-label="Range" role="group"]
              button.dash-range-btn [data-act="setRange" aria-pressed="false"] "7 days"
              button.dash-range-btn.is-on [data-act="setRange" aria-pressed="true"] "14 days"
              button.dash-range-btn [data-act="setRange" aria-pressed="false"] "30 days"
          div.dash-chart-wrap
            div.dash-chart-host
              svg.dash-chart [aria-label="Loads per day over the last 14 days" role="img"]
                (draws: line.dash-gridline, text.dash-tick, line.dash-axis, rect.dash-hit, path.dash-bar)
            div.dash-tip [role="status"]  (hidden at this width)
          details.dash-table-toggle
            summary "Show as a table"
            table.table.dash-table
              thead
                tr
                  th "Day"
                  th.num "Loads"
                  th "Outcome"
              tbody
                tr
                  td "Sep 30"
                  td.num "1"
                  td.dim "1 succeeded"
                … 13 more tr
        section.dash-card
          div.dash-card-head
            h2 "Your team"
            span.dim "Who's loading your data"
          ul.dash-team
            li.dash-person
              span.dash-avatar "A"
              div.dash-person-text
                b "admin"
                span.dim "2 loads · 120 records · last 5 hrs ago"
            … 1 more li.dash-person
      section.dash-pods [aria-label="Your pods"]
        button.dash-pod.is-warn [title="Show only ACME-PROD" data-act="setPod" aria-pressed="false"]
          div.dash-pod-head
            b "ACME-PROD"
            span.badge "Production"
          div.dash-health
            span.dash-health-dot
            b "Needs attention"
          div.dim.dash-health-note "Last load had record errors · 20 hrs ago"
          dl.dash-pod-facts
            div
              dt "Loads"
              dd "2"
            … 2 more div
        button.dash-pod.is-ok [title="Show only ACME-UAT" data-act="setPod" aria-pressed="false"]
          div.dash-pod-head
            b "ACME-UAT"
            span.badge "UAT"
          div.dash-health
            span.dash-health-dot
            b "Healthy"
          div.dim.dash-health-note "Last load went in cleanly · 5 hrs ago"
          dl.dash-pod-facts
            div
              dt "Loads"
              dd "1"
            … 2 more div
        button.dash-pod.is-quiet [title="Show only ACME-DEV1" data-act="setPod" aria-pressed="false"]
          div.dash-pod-head
            b "ACME-DEV1"
            span.badge "Development"
          div.dash-health
            span.dash-health-dot
            b "Quiet"
          div.dim.dash-health-note "No loads yet"
          dl.dash-pod-facts
            div
              dt "Loads"
              dd "0"
            … 2 more div
      div.dash-grid.dash-grid-even
        section.dash-card
          div.dash-card-head
            h2 "What's been happening"
            span.dim "Open one to see every step"
          ol.dash-feed
            li.dash-day "Today"
            li
              button.dash-event.is-ok [data-act="openUpload"]
                span.dash-event-icon "✓"
                span.dash-event-text
                  span "landed in"
                    b.mono "Worker.dat"
                    b "ACME-UAT"
                  span.dim "Core HR › Worker · 48 loaded · by admin"
                span.dash-event-time "08:14 AM"
            li.dash-day "Yesterday"
            li
              button.dash-event.is-warn [data-act="openUpload"]
                span.dash-event-icon "!"
                span.dash-event-text
                  span "landed in with record errors"
                    b.mono "Organization.dat"
                    b "ACME-PROD"
                  span.dim "Core HR › Organization · 1 loaded · 23 in error · by john.doe"
                span.dash-event-time "05:14 PM"
            … 1 more li
        … 1 more section.dash-card
```

## Dialog: An upload

Opened by: `css=.dash-event`

```text
div.modal-box.modal-large
  div.modal-head
    h2 "Upload #3"
    button.icon-btn [aria-label="Close"] "✕"
  div.modal-body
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
        a.push-log-link [href="#/logs/3"] "View API log ›"
  div.modal-foot
    button.btn.btn-primary "Close"
```
