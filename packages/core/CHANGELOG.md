# @bazokhan/sightglass-core

## 0.1.16

### Patch Changes

- Windows up to an hour (Last 5 minutes, Last hour) now read raw occurrences with bounded SQL aggregation, including the Database and Dependencies rankings, unless the window holds over 250,000 occurrences. Hourly aggregates floored the window to whole clock hours, so Overview totals and the chart axis covered up to two hours. The chart uses minute or 5-minute steps for these windows.

## 0.1.15

### Patch Changes

- Scheduled backups now verify the copy in a worker thread. The synchronous integrity check froze the event loop, including /readyz, for as long as it took to read the whole database.

## 0.1.14

### Patch Changes

- Fix server freezes and failed restarts: retention cleanup ran before the server started listening and, without indexes on the child tables, took minutes. It now runs after startup in small batches, with the indexes added.

## 0.1.13

### Patch Changes

- The dashboard now opens on the last 5 minutes of the first service instead of 24 hours of everything, and remembers the range and service you pick. The event rollup result is cached for a minute.

## 0.1.12

### Patch Changes

- Make the dashboard open faster on slow networks: web fonts no longer block the first paint, and each view loads only the data it shows (the Health data is fetched only on the Health view).

## 0.1.11

### Patch Changes

- Make Health plots readable, expose error detail actions, add aggregate search and pagination, and explain database/wall-time ratios. Format durations in human units and make occurrence actions explicit.

## 0.1.10

### Patch Changes

- Health charts mark process restarts with red dashed lines and show units (CPU %, Memory MB, Loop lag ms) with a restart count note.

## 0.1.9

### Patch Changes

- Dashboard polish: chart y axes size to their labels and the plot keeps room for the last x label, so nothing is clipped; the fixed account bar no longer overlaps the page header controls on desktop. Ranking row links are covered by a test.

## 0.1.8

### Patch Changes

- Read-only service access to the dashboard: a read-scoped API key can sign in on the login page (Use a read-only access key) and gets a signed, 8 hour, read-only viewer cookie. Audited, rate limited, revoked with the key, never reaches admin or write routes.

## 0.1.7

### Patch Changes

- Usage groups by context: GET /api/v1/usage/breakdown?by=jobId groups meters by a context or attribute key, and /usage now reports failures (ok=false) and costUsd. The dashboard Usage view shows both and a per-job table that opens the per-video view.

## 0.1.6

### Patch Changes

- API key scopes: keys carry ingest and/or read scopes. A read key may call the read-only routes with a Bearer header and no session; ingest-only keys stay ingest-only; scopes are manageable per key in the dashboard and by environment (SIGHTGLASS_API_KEY_SCOPES, SIGHTGLASS_KEY_SCOPES); constant-time static key compare; key use is audited with the scope used.

## 0.1.5

### Patch Changes

- Dependencies view per host (host rollup table with click-to-isolate drilldown) and event usage rollup (numeric event metrics - ms, chars, tokens - grouped by day, provider, model, jobId and episodeId, with the job linking to its per-video ctx=jobId operations view). New endpoints: /dependencies/hosts and /events/rollup.

## 0.1.4

### Patch Changes

- Dashboard v2: route-based detail pages (occurrence, trace waterfall, operation with p50/p95/p99 charts via uPlot), searchable/filterable operations table with context filters, Sentry-style errors view, smart empty state with retention info, and mobile layout fixes. Server: occurrences API now supports q search and repeated context filters with totals, plus new /errors, /context-keys, /operations/:operation/trend and /meta endpoints.

## 0.1.3

### Patch Changes

- bb754af: Point package homepages and README guides at the canonical Sightglass documentation domain.

## 0.1.2

### Patch Changes

- Correct update detection for the package-scoped GitHub releases produced by the Sightglass release workflow.

## 0.1.1

### Patch Changes

- Ship the production-ready Sightglass container with dashboard authentication, user administration, SMTP notifications, alerts, managed backups, update detection, and a Coolify deployment template.
