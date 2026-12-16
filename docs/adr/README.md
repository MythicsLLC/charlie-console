# Architecture decision records

One file per lasting decision, numbered in order. Copy `template.md`. A
decision is changed by a new ADR that supersedes the old one, never by editing it.

| # | Decision | Status |
| --- | --- | --- |
| [0001](0001-stack-and-repository.md) | Stack and repository layout | Accepted |
| [0002](0002-authentication-and-sessions.md) | Authentication, sessions and CSRF | Accepted |
| [0003](0003-ui-clone-approach.md) | Rebuilding the mockup's UI | Accepted |
| [0004](0004-branches-and-promotion.md) | Branches and promotion to prod | Accepted |
| [0005](0005-identity-in-neon-data-on-the-server.md) | Identity in Neon, customer data on the server | Superseded by 0009 (identity) |
| [0006](0006-self-hosted-deployment.md) | Self-hosted deployment on one Linux server | Accepted |
| [0007](0007-pod-secrets-encrypted-in-postgres.md) | Pod passwords encrypted in the local PostgreSQL | Accepted |
| [0008](0008-worker-and-postgres-queue.md) | A worker service with PostgreSQL as its queue | Accepted |
| [0009](0009-all-data-on-the-server.md) | All data on the server's own PostgreSQL | Accepted |
| [0010](0010-staging-tables-named-after-the-component.md) | A component's staging table is named after the component | Accepted |
| [0011](0011-validation-happens-through-the-rule-library.md) | Validation happens through the rule library | Accepted |
