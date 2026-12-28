# Load testing

The bounded k6 scenario in `tests/load/gateway.js` defaults to `http://127.0.0.1:3000`, ramps to at most 25 virtual users, runs for 50 seconds, and checks for under 1% failed requests and p95 latency below 500 ms. It sends `GET /health`; set `PROXY_PATH` and `API_KEY` to also exercise one configured gateway route. API keys are read from the environment and never printed by the scenario.

Run against a local gateway first:

```powershell
$env:BASE_URL = "http://127.0.0.1:3000"
$env:VUS = "5"
k6 run --include-system-env-vars tests/load/gateway.js
```

For an authorized staging test, verify the target and test window with its owner, then explicitly opt in:

```powershell
$env:BASE_URL = "https://staging.example.com"
$env:ALLOW_EXTERNAL_TARGET = "true"
$env:VUS = "5"
$env:PROXY_PATH = "/your/configured/path"
$env:API_KEY = "<staging-only-tenant-key>"
k6 run --include-system-env-vars tests/load/gateway.js
```

Use a staging tenant and a low initial `VUS`; increase it only with the service owner's approval. Do not target production or third-party hosts, and do not put credentials in the command line, source control, or test output. Unset the API key after the run with `Remove-Item Env:API_KEY`.

The scenario is a repeatable smoke baseline, not a capacity claim. Record the commit, environment, VUS, thresholds, and observed percentiles before making capacity decisions; database, Redis, and upstream saturation must be monitored separately.
