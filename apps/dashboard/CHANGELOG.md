# @bazokhan/sightglass-dashboard

## 0.1.2

### Patch Changes

- Dependencies view per host (host rollup table with click-to-isolate drilldown) and event usage rollup (numeric event metrics - ms, chars, tokens - grouped by day, provider, model, jobId and episodeId, with the job linking to its per-video ctx=jobId operations view). New endpoints: /dependencies/hosts and /events/rollup.

## 0.1.1

### Patch Changes

- Dashboard v2: route-based detail pages (occurrence, trace waterfall, operation with p50/p95/p99 charts via uPlot), searchable/filterable operations table with context filters, Sentry-style errors view, smart empty state with retention info, and mobile layout fixes. Server: occurrences API now supports q search and repeated context filters with totals, plus new /errors, /context-keys, /operations/:operation/trend and /meta endpoints.
