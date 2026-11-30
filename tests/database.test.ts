import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { Store } from "../apps/server/src/database.js";
import type { IngestEnvelope, Occurrence, UsageEvent } from "../packages/core/src/types.js";

function occurrence(): Occurrence {
  return { id: "occ-1", operation: "checkout", startedAt: new Date().toISOString(), durationMs: 120, status: "error", service: "shop", environment: "test", context: { tenantId: "tenant-1" }, database: { queryCount: 1, totalDurationMs: 40, operations: [{ id: "db-1", model: "Order", action: "create", atMs: 10, durationMs: 40, status: "success" }] }, dependencies: [{ id: "dep-1", host: "payments.example", method: "POST", path: "/charge", atMs: 50, durationMs: 60, status: "error", statusCode: 503 }], events: [], steps: [], usage: ["meter-1"], runtime: { pid: 1, uptimeSeconds: 10, memoryRssBytes: 100, memoryHeapUsedBytes: 50 }, distributed: { traceId: "a".repeat(32), spanId: "b".repeat(16) } };
}

function meter(timestamp: string): UsageEvent { return { id: "meter-1", occurrenceId: "occ-1", timestamp, service: "shop", environment: "test", meter: "orders.created", quantity: 1, unit: "order", tenantId: "tenant-1", attributes: { tenantId: "tenant-1" } }; }

describe("SQLite store", () => {
  it("ingests transactionally and deduplicates occurrence and meter IDs", () => {
    const store = new Store(":memory:"); const item = occurrence(); const payload: IngestEnvelope = { protocol: 1, occurrences: [item], meters: [meter(item.startedAt)], health: [] };
    store.ingest(payload); store.ingest(payload);
    const summary = store.summary("2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z") as Array<Record<string, number>>;
    expect(summary[0]?.calls).toBe(1); expect(summary[0]?.errors).toBe(1);
    expect(store.usage("2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z")).toHaveLength(1);
    expect(store.trend("2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z")).toMatchObject([{ calls: 1, errors: 1, errorRate: 100, p95: 120 }]);
    expect(store.usageTrend("2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z")).toMatchObject([{ meter: "orders.created", quantity: 1, events: 1 }]);
    expect(store.databaseRanking("2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z")).toHaveLength(1);
    expect(store.dependencyRanking("2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z")).toHaveLength(1);
    expect(store.schemaVersion()).toBe(5);
    expect((store.databaseRanking("2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z") as Array<Record<string, unknown>>)[0]?.sourceOperation).toBe("checkout");
    store.database.close();
  });

  it("reconstructs a distributed operation tree and detects process restarts", () => {
    const store = new Store(":memory:"); const parent = occurrence(); const child = occurrence(); child.id = "occ-2"; child.service = "worker"; child.operation = "fulfill"; child.distributed = { traceId: parent.distributed.traceId, spanId: "c".repeat(16), parentId: parent.distributed.spanId }; child.database.operations = []; child.dependencies = []; child.usage = [];
    store.ingest({ protocol: 1, occurrences: [parent, child], meters: [], health: [health("health-1", 100, 40), health("health-2", 200, 2)] });
    expect(store.trace(parent.distributed.traceId)).toHaveLength(2);
    expect((store.occurrence(parent.id) as { distributedOccurrences: unknown[] }).distributedOccurrences).toHaveLength(2);
    const rows = store.health("2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z") as Array<Record<string, number>>;
    expect(rows[1]?.restartDetected).toBe(1); expect(rows[1]?.restartCount).toBe(1); store.database.close();
  });

  it("upgrades a pre-migration database without losing existing health rows", () => {
    const directory = mkdtempSync(join(tmpdir(), "sightglass-upgrade-")); const path = join(directory, "old.sqlite");
    const legacy = new DatabaseSync(path); legacy.exec("CREATE TABLE health_samples (id TEXT PRIMARY KEY, service TEXT NOT NULL, environment TEXT NOT NULL, timestamp TEXT NOT NULL, cpu_percent REAL NOT NULL, memory_rss_bytes INTEGER NOT NULL, heap_used_bytes INTEGER NOT NULL, event_loop_lag_ms REAL NOT NULL, uptime_seconds REAL NOT NULL, pid INTEGER NOT NULL); INSERT INTO health_samples VALUES ('legacy', 'api', 'prod', '2026-01-01T00:00:00.000Z', 1, 2, 1, 0, 10, 7)"); legacy.close();
    const store = new Store(path); expect(store.schemaVersion()).toBe(5); expect(store.health("2025-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z")).toHaveLength(1); store.database.close(); rmSync(directory, { recursive: true, force: true });
  });

  it("retains exact usage totals beyond ordinary aggregate retention", () => {
    const store = new Store(":memory:"); const old = "2020-01-01T00:00:00.000Z";
    store.ingest({ protocol: 1, occurrences: [], meters: [meter(old)], health: [] }); store.cleanup(1, 1, 1);
    expect(store.usage("2019-01-01T00:00:00.000Z", "2021-01-01T00:00:00.000Z")).toHaveLength(1); expect(store.usageRows("2019-01-01T00:00:00.000Z", "2021-01-01T00:00:00.000Z")).toHaveLength(1); store.database.close();
  });

  it("cleans up old occurrences in batches, cascades to child rows and uses the child indexes", async () => {
    const store = new Store(":memory:"); store.ensureCleanupIndexes();
    const first = occurrence(); first.startedAt = "2020-01-01T00:00:00.000Z"; first.status = "success";
    store.ingest({ protocol: 1, occurrences: [first], meters: [], health: [] });
    await store.cleanupInBatches(1, 1, 1, 1);
    expect(store.database.prepare("SELECT COUNT(*) n FROM occurrences").get()).toEqual({ n: 0 });
    expect(store.database.prepare("SELECT COUNT(*) n FROM database_operations").get()).toEqual({ n: 0 });
    const plan = store.database.prepare("EXPLAIN QUERY PLAN SELECT 1 FROM database_operations WHERE occurrence_id = ?").all("x") as Array<{ detail: string }>;
    expect(plan.map((row) => row.detail).join(" ")).toContain("idx_database_operations_occurrence"); store.database.close();
  });

  it("applies service and environment filters consistently", () => {
    const store = new Store(":memory:"); const first = occurrence(); const second = occurrence(); second.id = "occ-other"; second.service = "worker"; second.environment = "production"; second.database.operations = []; second.dependencies = []; second.usage = [];
    store.ingest({ protocol: 1, occurrences: [first, second], meters: [meter(first.startedAt)], health: [health("health-1", 1, 10)] });
    const range = ["2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z"] as const;
    expect(store.summary(...range, { service: "shop", environment: "test" })).toHaveLength(1);
    expect(store.summary(...range, { environment: "missing" })).toHaveLength(0);
    expect(store.occurrences({ from: range[0], to: range[1], environment: "production", limit: 50, offset: 0 })).toMatchObject({ total: 1 });
    expect(store.databaseRanking(...range, { service: "worker" })).toHaveLength(0);
    expect(store.usage(...range, { service: "shop", environment: "test" })).toHaveLength(1);
    expect(store.usageRows(...range, { environment: "production" })).toHaveLength(0);
    expect(store.health(...range, { service: "shop", environment: "test" })).toHaveLength(1);
    expect(store.services()).toEqual(expect.arrayContaining([expect.objectContaining({ service: "shop", environment: "test" }), expect.objectContaining({ service: "worker", environment: "production" })]));
    store.database.close();
  });

  it("searches occurrences with free text and business context, and groups errors", () => {
    const store = new Store(":memory:"); const first = occurrence(); const second = occurrence(); second.id = "occ-2"; second.operation = "refund"; second.context = { tenantId: "tenant-2", userId: "user-9" }; second.error = { type: "PaymentError", message: "card declined\nstack line" }; second.database.operations = []; second.dependencies = []; second.usage = [];
    store.ingest({ protocol: 1, occurrences: [first, second], meters: [], health: [] });
    const range = { from: "2000-01-01T00:00:00.000Z", to: "2100-01-01T00:00:00.000Z" };
    expect(store.occurrences({ ...range, q: "refund", limit: 50, offset: 0 })).toMatchObject({ total: 1 });
    expect(store.occurrences({ ...range, q: "PaymentError", limit: 50, offset: 0 }).rows[0]).toMatchObject({ id: "occ-2" });
    expect(store.occurrences({ ...range, q: "100%", limit: 50, offset: 0 })).toMatchObject({ total: 0 });
    expect(store.occurrences({ ...range, context: [{ key: "tenantId", value: "tenant-1" }], limit: 50, offset: 0 })).toMatchObject({ total: 1 });
    expect(store.occurrences({ ...range, context: [{ key: "tenantId", value: "tenant-1" }, { key: "userId", value: "user-9" }], limit: 50, offset: 0 })).toMatchObject({ total: 0 });
    expect(store.contextKeys(range.from, range.to)).toEqual(["tenantId", "userId"]);
    const errors = store.errors(range.from, range.to) as Array<Record<string, unknown>>;
    expect(errors).toHaveLength(2);
    expect(errors).toEqual(expect.arrayContaining([expect.objectContaining({ operation: "refund", type: "PaymentError", message: "card declined", count: 1, sampleId: "occ-2" }), expect.objectContaining({ operation: "checkout", type: "UnknownError", message: "(no error detail)", count: 1, sampleId: "occ-1" })]));
    const trend = store.operationTrend("checkout", range.from, range.to) as Array<Record<string, unknown>>;
    expect(trend).toHaveLength(1); expect(trend[0]).toMatchObject({ calls: 1, errors: 1, p50: 120, p95: 120, p99: 120 });
    expect(store.operationTrend("missing", range.from, range.to)).toHaveLength(0);
    store.database.close();
  });
  it("groups usage by context key and surfaces failures and cost", () => {
    const store = new Store(":memory:");
    const first = occurrence(); first.context = { jobId: "job-9" };
    const second = occurrence(); second.id = "occ-2"; second.context = { jobId: "job-10" }; second.database = { ...second.database, operations: [] }; second.dependencies = [];
    const m = (id: string, occ: string, quantity: number, attributes: UsageEvent["attributes"]): UsageEvent => ({ id, occurrenceId: occ, timestamp: first.startedAt, service: "shop", environment: "test", meter: "ai.calls", quantity, attributes });
    store.ingest({ protocol: 1, occurrences: [first, second], meters: [m("m1", "occ-1", 1, { jobId: "job-9", ok: true, costUsd: 0.25, ms: 100 }), m("m2", "occ-1", 1, { jobId: "job-9", ok: false, costUsd: 0.5, ms: 50 }), m("m3", "occ-2", 1, { ok: true })], health: [] });
    const range = ["2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z"] as const;
    const rows = store.usageBreakdown(range[0], range[1], "jobId") as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.group === "job-9")).toMatchObject({ meter: "ai.calls", quantity: 2, events: 2, failures: 1, costUsd: 0.75, totalMs: 150 });
    expect(rows.find((row) => row.group === "job-10")).toMatchObject({ events: 1, failures: 0 });
    expect(store.usageBreakdown(range[0], range[1], "jobId", { value: "job-9" })).toHaveLength(1);
    expect(store.usageBreakdown(range[0], range[1], "jobId", { service: "other" })).toHaveLength(0);
    expect(() => store.usageBreakdown(range[0], range[1], "a'b")).toThrow();
    const usage = store.usage(range[0], range[1]) as Array<Record<string, unknown>>;
    expect(usage[0]).toMatchObject({ meter: "ai.calls", events: 3, failures: 1, costUsd: 0.75 });
    store.database.close();
  });
  it("rolls up event metrics by day, model and job, and ranks dependency hosts", () => {
    const store = new Store(":memory:");
    const first = occurrence(); first.events = [{ id: "ev-1", name: "planner.provider", atMs: 5, attributes: { provider: "openai", model: "gpt-5", status: "success", ms: 800, chars: 1200, tokens: 300 } }]; first.context = { tenantId: "tenant-1", jobId: "job-7", episodeId: "ep-3" };
    const second = occurrence(); second.id = "occ-2"; second.events = [{ id: "ev-2", name: "planner.provider", atMs: 6, attributes: { provider: "openai", model: "gpt-5", status: "error", ms: 400, chars: 600, tokens: 150 } }]; second.context = { jobId: "job-7", episodeId: "ep-3" }; second.database.operations = []; second.dependencies = []; second.usage = [];
    store.ingest({ protocol: 1, occurrences: [first, second], meters: [], health: [] });
    const range = ["2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z"] as const;
    const rollup = store.eventRollup(range[0], range[1]) as Array<Record<string, unknown>>;
    expect(rollup).toHaveLength(1);
    expect(rollup[0]).toMatchObject({ name: "planner.provider", provider: "openai", model: "gpt-5", jobId: "job-7", episodeId: "ep-3", calls: 2, errors: 1, totalMs: 1200, chars: 1800, tokens: 450 });
    expect(store.eventRollup(range[0], range[1], { name: "planner" })).toHaveLength(1);
    expect(store.eventRollup(range[0], range[1], { name: "missing" })).toHaveLength(0);
    expect(store.eventRollup(range[0], range[1], { context: [{ key: "jobId", value: "job-7" }] })).toHaveLength(1);
    expect(store.eventRollup(range[0], range[1], { service: "missing" })).toHaveLength(0);
    const hosts = store.dependencyHosts(range[0], range[1]) as Array<Record<string, unknown>>;
    expect(hosts).toHaveLength(1);
    expect(hosts[0]).toMatchObject({ host: "payments.example", calls: 1, errors: 1, operations: 1 });
    store.database.close();
  });
});

function health(id: string, pid: number, uptimeSeconds: number) { return { id, service: "shop", environment: "test", timestamp: new Date(Date.now() + (id.endsWith("2") ? 1000 : 0)).toISOString(), cpuPercent: 1, memoryRssBytes: 2, memoryHeapUsedBytes: 1, eventLoopLagMs: 0, uptimeSeconds, pid, hostMemoryTotalBytes: 10, hostMemoryFreeBytes: 5, hostLoad1m: 0 }; }

describe("windows shorter than an hour", () => {
  const at = (minutes: number) => new Date(Date.UTC(2026, 10, 30, 20, minutes, 0)).toISOString();
  const make = (id: string, minutes: number, status: "success" | "error", durationMs: number): Occurrence => ({ ...occurrence(), id, startedAt: at(minutes), status, durationMs, database: { queryCount: 0, totalDurationMs: 0, operations: [] }, dependencies: [] });

  it("counts only the occurrences inside the window, not the whole clock hour", () => {
    const store = new Store(":memory:");
    // All inside the 20:00 clock hour: two outside the last-5-minutes window, three inside.
    store.ingest({ protocol: 1, occurrences: [make("a", 1, "success", 10), make("b", 20, "success", 10), make("c", 52, "success", 100), make("d", 54, "error", 300), make("e", 56, "success", 200)], meters: [], health: [] });
    const rows = store.summary(at(51), at(57)) as Array<Record<string, number>>;
    expect(rows[0]?.calls).toBe(3); expect(rows[0]?.errors).toBe(1);
    expect(rows[0]?.averageMs).toBe(200);
    expect(rows[0]).toMatchObject({ p50: 200, p95: 300, p99: 300, errorRate: 33 });
    const trend = store.trend(at(51), at(57)) as Array<Record<string, unknown>>;
    expect(trend.map((row) => row.calls)).toEqual([1, 1, 1]);
    expect(trend.map((row) => row.hour)).toEqual([at(52), at(54), at(56)]);
    // Longer windows still use hourly aggregates.
    expect((store.summary(at(0), at(59)) as Array<Record<string, number>>)[0]?.calls).toBe(5);
    expect((store.summary("2026-11-29T00:00:00.000Z", "2026-12-01T00:00:00.000Z") as Array<Record<string, number>>)[0]?.calls).toBe(5);
    store.database.close();
  });

  it("applies the service filter", () => {
    const store = new Store(":memory:");
    store.ingest({ protocol: 1, occurrences: [{ ...make("a", 52, "success", 10), service: "one" }, { ...make("b", 53, "success", 10), service: "two" }], meters: [], health: [] });
    const rows = store.summary(at(51), at(57), { service: "two" }) as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1); expect(rows[0]?.service).toBe("two");
    store.database.close();
  });

  it("ranks database and dependency calls inside the window only, and honours the environment filter", () => {
    const store = new Store(":memory:"); const now = Date.now();
    const inside = { ...occurrence(), id: "in", startedAt: new Date(now - 60_000).toISOString() };
    store.ingest({ protocol: 1, occurrences: [inside], meters: [], health: [] });
    const from = new Date(now - 5 * 60_000).toISOString(); const to = new Date(now).toISOString();
    expect(store.databaseRanking(from, to)).toHaveLength(1);
    expect(store.dependencyRanking(from, to)).toHaveLength(1);
    expect(store.dependencyHosts(from, to)).toHaveLength(1);
    expect(store.databaseRanking(from, to, { environment: "test" })).toHaveLength(1);
    expect(store.databaseRanking(from, to, { environment: "other" })).toHaveLength(0);
    expect(store.dependencyRanking(new Date(now - 3 * 3_600_000).toISOString(), new Date(now - 2 * 3_600_000).toISOString())).toHaveLength(0);
    store.database.close();
  });
});
