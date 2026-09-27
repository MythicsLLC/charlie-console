# Charlie Console

Mythics' console for preparing, validating and loading Oracle HCM data through
HCM Data Loader (HDL).

| Folder | What's in it |
| --- | --- |
| [`docs/PRODUCTION_PLAN.md`](docs/PRODUCTION_PLAN.md) | The plan for the production app. Part B is the exact UI spec. |
| [`mockup/`](mockup/) | The clickable mockup: the frozen reference for behaviour and styling |

## Run the mockup

Needs Python 3 only; there are no dependencies.

```bash
python mockup/run.py --open      # http://127.0.0.1:8420
python mockup/run.py --reset     # reseed the demo data
```

Demo accounts: `admin` (Administrator), `user` (Analyst), `acme.customer`
(Customer).

## Status

The production app hasn't been started yet. See the roadmap in
[`docs/PRODUCTION_PLAN.md`](docs/PRODUCTION_PLAN.md#10-roadmap).
