# @bazokhan/sightglass-core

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
