# Opportunity Scanner (n8n logic and offline tests)

Code I use around a personal job and freelance opportunity scanner that runs in a self-hosted n8n instance. Opportunities are scored and stored in a Google Sheet, and a Telegram bot sends me the best ones. The code here is the decision logic and the offline tests for it. It is plain Node.js with no dependencies, and none of it connects to n8n, Sheets, Telegram or any API.

I built this with AI assistance (Claude). I direct the design and rules, review the output, and run the tests.

## Files

| File | What it does |
|---|---|
| `notifier.js` | Planning logic for the notifier step. It assigns stable IDs, routes scored rows (80+ immediate, 65-79 daily digest, 50-64 sheet only), flags duplicates across sources, limits sends to a daily cap, respects a 07:00-23:00 IST sending window, and writes an audit trail. |
| `common.js` | Helpers: IST time handling, text normalisation, URL canonicalisation, hashing, flag handling. |
| `sim.js` | A small simulated "world" (rows, audit log, sent messages) used to run the notifier through ticks, crashes and failed writes. |
| `arbitrate_harness.js` | Offline harness for the rules that handle Telegram button presses (Save, Skip, and so on): callback parsing, stale-card checks (48 hours) and duplicate-press handling. It models the written spec, not the production workflow. |
| `prepare_validator.js` | Checks model-written application drafts against source facts, using fake candidate data. It rejects unsupported numbers and achievement claims and checks the output shape and token-cost logging. |

## Run

```
node arbitrate_harness.js    # 54 pass, 0 fail, 10 listed as not tested
node prepare_validator.js    # 38 pass, 0 fail
```

## Limits

- The tests use synthetic data. They show the rules are consistent, not that the live workflow behaves identically.
- `arbitrate_harness.js` prints a list of things it does not cover, for example real Sheets writes and real Telegram or n8n latency.
- `sim.js` is a helper for notifier simulations and is not a test suite by itself.
