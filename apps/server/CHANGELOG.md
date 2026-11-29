# @bazokhan/sightglass-server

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
