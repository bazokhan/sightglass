# @bazokhan/sightglass-server

## 0.1.16

### Patch Changes

- Windows up to an hour (Last 5 minutes, Last hour) now read raw occurrences with bounded SQL aggregation, including the Database and Dependencies rankings, unless the window holds over 250,000 occurrences. Hourly aggregates floored the window to whole clock hours, so Overview totals and the chart axis covered up to two hours. The chart uses minute or 5-minute steps for these windows.
- Updated dependencies
  - @bazokhan/sightglass-core@0.1.16

## 0.1.15

### Patch Changes

- Scheduled backups now verify the copy in a worker thread. The synchronous integrity check froze the event loop, including /readyz, for as long as it took to read the whole database.
- Updated dependencies
  - @bazokhan/sightglass-core@0.1.15

## 0.1.14

### Patch Changes

- Fix server freezes and failed restarts: retention cleanup ran before the server started listening and, without indexes on the child tables, took minutes. It now runs after startup in small batches, with the indexes added.
- Updated dependencies
  - @bazokhan/sightglass-core@0.1.14

## 0.1.13

### Patch Changes

- The dashboard now opens on the last 5 minutes of the first service instead of 24 hours of everything, and remembers the range and service you pick. The event rollup result is cached for a minute.
- Updated dependencies
  - @bazokhan/sightglass-core@0.1.13

## 0.1.12

### Patch Changes

- Make the dashboard open faster on slow networks: web fonts no longer block the first paint, and each view loads only the data it shows (the Health data is fetched only on the Health view).
- Updated dependencies
  - @bazokhan/sightglass-core@0.1.12

## 0.1.11

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.11

## 0.1.10

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.10

## 0.1.9

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.9

## 0.1.8

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.8

## 0.1.7

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.7

## 0.1.6

### Patch Changes

- API key scopes: keys carry ingest and/or read scopes. A read key may call the read-only routes with a Bearer header and no session; ingest-only keys stay ingest-only; scopes are manageable per key in the dashboard and by environment (SIGHTGLASS_API_KEY_SCOPES, SIGHTGLASS_KEY_SCOPES); constant-time static key compare; key use is audited with the scope used.
- Updated dependencies
  - @bazokhan/sightglass-core@0.1.6

## 0.1.5

### Patch Changes

- Dependencies view per host (host rollup table with click-to-isolate drilldown) and event usage rollup (numeric event metrics - ms, chars, tokens - grouped by day, provider, model, jobId and episodeId, with the job linking to its per-video ctx=jobId operations view). New endpoints: /dependencies/hosts and /events/rollup.
- Updated dependencies
  - @bazokhan/sightglass-core@0.1.5

## 0.1.4

### Patch Changes

- Dashboard v2: route-based detail pages (occurrence, trace waterfall, operation with p50/p95/p99 charts via uPlot), searchable/filterable operations table with context filters, Sentry-style errors view, smart empty state with retention info, and mobile layout fixes. Server: occurrences API now supports q search and repeated context filters with totals, plus new /errors, /context-keys, /operations/:operation/trend and /meta endpoints.
- Updated dependencies
  - @bazokhan/sightglass-core@0.1.4

## 0.1.3

### Patch Changes

- Updated dependencies [bb754af]
  - @bazokhan/sightglass-core@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.1
