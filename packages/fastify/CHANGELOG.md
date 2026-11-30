# @bazokhan/sightglass-fastify

## 0.1.16

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.16

## 0.1.15

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.15

## 0.1.14

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.14

## 0.1.13

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.13

## 0.1.12

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.12

## 0.1.11

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.11

## 0.1.10

### Patch Changes

- Health charts mark process restarts with red dashed lines and show units (CPU %, Memory MB, Loop lag ms) with a restart count note.
- Updated dependencies
  - @bazokhan/sightglass-core@0.1.10

## 0.1.9

### Patch Changes

- Dashboard polish: chart y axes size to their labels and the plot keeps room for the last x label, so nothing is clipped; the fixed account bar no longer overlaps the page header controls on desktop. Ranking row links are covered by a test.
- Updated dependencies
  - @bazokhan/sightglass-core@0.1.9

## 0.1.8

### Patch Changes

- Read-only service access to the dashboard: a read-scoped API key can sign in on the login page (Use a read-only access key) and gets a signed, 8 hour, read-only viewer cookie. Audited, rate limited, revoked with the key, never reaches admin or write routes.
- Updated dependencies
  - @bazokhan/sightglass-core@0.1.8

## 0.1.7

### Patch Changes

- Usage groups by context: GET /api/v1/usage/breakdown?by=jobId groups meters by a context or attribute key, and /usage now reports failures (ok=false) and costUsd. The dashboard Usage view shows both and a per-job table that opens the per-video view.
- Updated dependencies
  - @bazokhan/sightglass-core@0.1.7

## 0.1.6

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.6

## 0.1.5

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.5

## 0.1.4

### Patch Changes

- Updated dependencies
  - @bazokhan/sightglass-core@0.1.4

## 0.1.3

### Patch Changes

- bb754af: Point package homepages and README guides at the canonical Sightglass documentation domain.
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
