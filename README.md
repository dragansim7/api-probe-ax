# API Probe AX

A bounded benchmark runner for a small, explicit set of API endpoints that you own or are authorized to test. It compares conservative worker/delay profiles, fixed header sets, connection reuse, and limited network-error retry policies.

The runner is intentionally not a general-purpose domain scanner. It accepts only configured endpoints whose origins are in `allowedOrigins`, uses a fixed client identity, and stops the entire benchmark on authentication failures, 403/429/503 responses, or detected challenge/CAPTCHA content. It does not retry around server responses, rotate headers or proxies, or support large domain lists.

## Requirements

- Node.js 22 or newer
- Test credentials supplied through environment variables

The CLI has no third-party runtime dependencies and uses Node's built-in `fetch` (Undici). The Android app uses Capacitor's native HTTP API.

## Configure

Copy `config.example.json` and change the origins and endpoint paths to your authorized test API. Keep passwords, tokens, cookies, custom-header values, and request bodies out of the config file; point the config at environment variable names instead.

Supported `auth.type` values:

- `none`
- `bearer` with `tokenEnv`
- `basic` with `usernameEnv` and `passwordEnv`
- `cookie` with `cookieEnv` (cookies set by the endpoint are retained in memory for that endpoint during the run)
- `header` with `name` and `valueEnv`

Only GET, HEAD, and POST are accepted. POST bodies can be supplied by a `bodyEnv` variable. Redirects are not followed. Each endpoint must be HTTPS, except localhost HTTP for local test servers.

Each experiment defines a fixed worker count, per-worker request delay plus optional jitter, connection reuse, a static header set, and retry policy. Header profiles do not rotate. Retries are limited to at most one network-error retry for GET/HEAD; HTTP responses are never retried. The default total request budget is 100; hard limits are 500 total requests, 4 workers, 10 endpoints, 10 experiments, a 500 ms minimum delay, and a 2 minute run duration. Planned requests, including configured network retries, must fit the declared budget.

An experiment may include `authOverrides`, keyed by endpoint ID, to compare a different supported auth/session mode for that endpoint. Each experiment and endpoint pair gets a fresh in-memory session. Experiment order and endpoint order follow the config; request batch size is fixed at one.

## Run

```sh
export API_TEST_TOKEN='...'
export API_TEST_COOKIE='session=...'
export API_TEST_STATUS_COOKIE='session=...'
npm start -- ./config.json
```

Results are appended as one JSON record per run to `results/runs.jsonl`; the recommendation file is replaced on each run. Credentials, response bodies, and full target URLs are not written to either file. Failed or blocked runs produce no eligible recommendation. A clean run ranks experiments by success rate, p95 latency, and latency coefficient of variation. The score is `successRate * 100 - min(p95Ms / 100, 50) - min(coefficientOfVariation * 10, 25)`; any protection signal or incomplete experiment is ineligible.

On a stop signal, the runner aborts in-flight requests, records the signal and any `Retry-After` delay, and exits with status 2. Review the API owner's guidance before running again; the harness does not automatically retry, wait out a challenge, or resume.

## Safety limits

- Use only owned or explicitly authorized test endpoints and test credentials.
- Keep the endpoint list finite and the request budget conservative.
- Configure exact allowed origins; endpoints outside those origins are rejected before network activity.
- A protection or overload response stops all experiments, not just the current profile.
- Results keep aggregate signal/status information only; bounded response snippets are inspected in memory and discarded.

Run the unit and local-server tests with:

```sh
npm test
```

## Android app

The Android wrapper provides a touch-friendly config loader, collects referenced credentials in password fields for one run, and lets you copy aggregate results. It does not persist credentials or add domain-list, proxy-rotation, or identity-rotation features. It uses Capacitor's native HTTP API, so authorized APIs do not need WebView CORS configuration.

The native HTTP bridge buffers response bodies before the runner inspects a bounded 64 KiB snippet. Keep probe responses small. Native requests use 15-second connect/read timeouts; if a stop signal arrives, already-started native requests may continue until those timeouts, but no new requests are scheduled.

Build requirements are Node.js 22+, JDK 21, and Android SDK platform/build tools 35. To generate or sync the native project and build a debug APK:

```sh
npm ci
npm run android:apk
```

The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. The Android APK workflow also builds this artifact and uploads it from GitHub Actions on manual runs or relevant pushes.

The bundled example is only a schema reference and cannot be run from the app. Import a config that you have updated for your authorized test API.
