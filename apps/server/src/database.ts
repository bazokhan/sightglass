import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { HealthSample, IngestEnvelope, Occurrence, UsageEvent } from "@bazokhan/sightglass-core";

type Row = Record<string, unknown>;
type TelemetryFilters = { service?: string; environment?: string };

export class Store {
  readonly database: DatabaseSync;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.database = new DatabaseSync(path);
    this.database.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
    this.migrate();
    this.database.exec("PRAGMA optimize");
  }

  ingest(envelope: IngestEnvelope): { occurrences: number; meters: number; health: number } {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      for (const occurrence of envelope.occurrences) this.insertOccurrence(occurrence);
      for (const meter of envelope.meters) this.insertMeter(meter);
      for (const sample of envelope.health) this.insertHealth(sample);
      this.database.exec("COMMIT");
      return { occurrences: envelope.occurrences.length, meters: envelope.meters.length, health: envelope.health.length };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  // Hourly aggregates cannot answer a window shorter than an hour: flooring the bounds to the hour returned whole
  // clock-hours, so "Last 5 minutes" showed up to two hours of calls. Short windows read the raw occurrences instead.
  // Raw reads are used for windows up to an hour, unless the window holds more than RAW_ROW_LIMIT occurrences. SQLite
  // calls are synchronous, so a huge window would hold the event loop; those fall back to hourly aggregates.
  private shortWindow(from: string, to: string, filters: TelemetryFilters = {}): boolean {
    const span = new Date(to).valueOf() - new Date(from).valueOf();
    if (!(span >= 0 && span <= SHORT_WINDOW_MS)) return false;
    const { where, params } = this.rawWhere(from, to, filters);
    return Number((this.database.prepare(`SELECT COUNT(*) count FROM (SELECT 1 FROM occurrences WHERE ${where} LIMIT ${RAW_ROW_LIMIT + 1})`).get(...params) as Row).count) <= RAW_ROW_LIMIT;
  }

  private rawWhere(from: string, to: string, filters: TelemetryFilters, child = false): { where: string; params: Array<string | number> } {
    const clauses = ["started_at >= ?", "started_at <= ?"]; const params: Array<string | number> = [from, to];
    if (filters.service) { clauses.push("service = ?"); params.push(filters.service); }
    if (filters.environment) {
      // Child rows carry no environment column, so match it through the parent occurrence inside the same window.
      if (child) { clauses.push("occurrence_id IN (SELECT id FROM occurrences WHERE started_at >= ? AND started_at <= ? AND environment = ?)"); params.push(from, to, filters.environment); }
      else { clauses.push("environment = ?"); params.push(filters.environment); }
    }
    return { where: clauses.join(" AND "), params };
  }

  // Percentile picked by the same rule as percentile(): the value at rank ceil(q * n), computed in SQL so memory stays bounded.
  private rankedPercentiles(table: string, where: string, params: Array<string | number>, partition: string, quantiles: number[]): Map<string, number[]> {
    const picks = quantiles.map((q, index) => `MAX(CASE WHEN rn = (${q} * cnt + 99) / 100 THEN duration_ms END) q${index}`).join(", ");
    const rows = this.database.prepare(`WITH ranked AS (SELECT ${partition} AS grp, duration_ms, ROW_NUMBER() OVER (PARTITION BY ${partition} ORDER BY duration_ms) rn, COUNT(*) OVER (PARTITION BY ${partition}) cnt FROM ${table} WHERE ${where}) SELECT grp, ${picks} FROM ranked GROUP BY grp`).all(...params) as Row[];
    return new Map(rows.map((row) => [String(row.grp), quantiles.map((_, index) => Math.round(Number(row[`q${index}`] ?? 0) * 100) / 100)]));
  }

  summary(from: string, to: string, filters: TelemetryFilters = {}): object {
    if (this.shortWindow(from, to, filters)) {
      const { where, params } = this.rawWhere(from, to, filters);
      const key = "service || '\u241f' || operation";
      const percentiles = this.rankedPercentiles("occurrences", where, params, key, [50, 95, 99]);
      const rows = this.database.prepare(`SELECT operation, service, COUNT(*) calls, SUM(status = 'error') errors, SUM(request_status IN (401, 403)) unauthorized, SUM(duration_ms) duration_sum, SUM(db_duration_ms) db_duration_sum FROM occurrences WHERE ${where} GROUP BY operation, service ORDER BY calls DESC`).all(...params) as Row[];
      return rows.map((row) => { const [p50, p95, p99] = percentiles.get(`${row.service}\u241f${row.operation}`) ?? [0, 0, 0]; return { operation: row.operation, service: row.service, calls: row.calls, errors: row.errors, unauthorized: row.unauthorized, errorRate: percent(Number(row.errors), Number(row.calls)), averageMs: ratio(Number(row.duration_sum), Number(row.calls)), p50, p95, p99, dbShare: percent(Number(row.db_duration_sum), Number(row.duration_sum)) }; });
    }
    return this.summaryFromAggregates(from, to, filters);
  }

  private summaryFromAggregates(from: string, to: string, filters: TelemetryFilters): object {
    const { where, params } = rangeWhere("hour", hour(from), hour(to), filters);
    const rows = this.database.prepare(`SELECT operation, service, SUM(call_count) calls, SUM(error_count) errors, SUM(unauthorized_count) unauthorized, SUM(duration_sum) duration_sum, SUM(db_duration_sum) db_duration_sum, GROUP_CONCAT(latencies_json, '|') latency_groups FROM hourly_aggregates WHERE ${where} GROUP BY operation, service ORDER BY calls DESC`).all(...params) as Row[];
    return rows.map((row) => {
      const latencies = String(row.latency_groups ?? "").split("|").flatMap((group) => safeNumbers(group));
      return { operation: row.operation, service: row.service, calls: row.calls, errors: row.errors, unauthorized: row.unauthorized, errorRate: percent(Number(row.errors), Number(row.calls)), averageMs: ratio(Number(row.duration_sum), Number(row.calls)), p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95), p99: percentile(latencies, 0.99), dbShare: percent(Number(row.db_duration_sum), Number(row.duration_sum)) };
    });
  }

  // Short windows use minute buckets (up to 10 minutes) or 5-minute buckets (up to an hour). The field is still named
  // "hour" in the response and holds the bucket start.
  trend(from: string, to: string, filters: TelemetryFilters = {}): object[] {
    if (this.shortWindow(from, to, filters)) {
      const size = new Date(to).valueOf() - new Date(from).valueOf() <= 600_000 ? 60 : 300;
      const { where, params } = this.rawWhere(from, to, filters);
      const bucket = `(CAST(strftime('%s', started_at) AS INTEGER) / ${size}) * ${size}`;
      const percentiles = this.rankedPercentiles("occurrences", where, params, bucket, [95]);
      const rows = this.database.prepare(`SELECT ${bucket} bucket, COUNT(*) calls, SUM(status = 'error') errors, SUM(duration_ms) duration_sum FROM occurrences WHERE ${where} GROUP BY bucket ORDER BY bucket`).all(...params) as Row[];
      return rows.map((row) => ({ hour: new Date(Number(row.bucket) * 1000).toISOString(), calls: row.calls, errors: row.errors, errorRate: percent(Number(row.errors), Number(row.calls)), averageMs: ratio(Number(row.duration_sum), Number(row.calls)), p95: percentiles.get(String(row.bucket))?.[0] ?? 0 }));
    }
    return this.trendFromAggregates(from, to, filters);
  }

  private trendFromAggregates(from: string, to: string, filters: TelemetryFilters): object[] {
    const { where, params } = rangeWhere("hour", hour(from), hour(to), filters);
    const rows = this.database.prepare(`SELECT hour, SUM(call_count) calls, SUM(error_count) errors, SUM(duration_sum) duration_sum, GROUP_CONCAT(latencies_json, '|') latency_groups FROM hourly_aggregates WHERE ${where} GROUP BY hour ORDER BY hour`).all(...params) as Row[];
    return rows.map((row) => {
      const latencies = String(row.latency_groups ?? "").split("|").flatMap((group) => safeNumbers(group));
      return { hour: row.hour, calls: row.calls, errors: row.errors, errorRate: percent(Number(row.errors), Number(row.calls)), averageMs: ratio(Number(row.duration_sum), Number(row.calls)), p95: percentile(latencies, 0.95) };
    });
  }

  occurrences(filters: { from: string; to: string; service?: string; environment?: string; operation?: string; status?: string; q?: string; context?: Array<{ key: string; value: string }>; limit: number; offset: number }): { rows: object[]; total: number } {
    const { clauses, params } = occurrenceWhere(filters);
    const where = clauses.join(" AND ");
    const total = Number((this.database.prepare(`SELECT COUNT(*) count FROM occurrences WHERE ${where}`).get(...params) as Row).count);
    const rows = (this.database.prepare(`SELECT id, operation, started_at startedAt, duration_ms durationMs, status, service, environment, trace_id traceId, parent_id parentId, context_json context, error_json error FROM occurrences WHERE ${where} ORDER BY started_at DESC LIMIT ? OFFSET ?`).all(...params, filters.limit, filters.offset) as Row[]).map(hydrateListRow);
    return { rows, total };
  }

  errors(from: string, to: string, filters: TelemetryFilters = {}): object[] {
    const { clauses, params } = occurrenceWhere({ from, to, ...filters, status: "error" });
    const groupedType = "COALESCE(json_extract(error_json, '$.type'), 'UnknownError')";
    const groupedMessage = "COALESCE(substr(json_extract(error_json, '$.message'), 1, instr(json_extract(error_json, '$.message') || char(10), char(10)) - 1), '(no error detail)')";
    const rows = this.database.prepare(`SELECT operation, ${groupedType} type, ${groupedMessage} message, COUNT(*) count, MIN(started_at) firstSeen, MAX(started_at) lastSeen FROM occurrences WHERE ${clauses.join(" AND ")} GROUP BY operation, type, message ORDER BY count DESC, lastSeen DESC LIMIT 200`).all(...params) as Row[];
    const sample = this.database.prepare(`SELECT id FROM occurrences WHERE status = 'error' AND started_at >= ? AND started_at <= ? AND operation = ? AND ${groupedType} = ? AND ${groupedMessage} = ? ORDER BY started_at DESC LIMIT 1`);
    return rows.map((row) => ({ ...row, sampleId: String((sample.get(from, to, String(row.operation), String(row.type), String(row.message)) as Row | undefined)?.id ?? "") }));
  }

  contextKeys(from: string, to: string, filters: TelemetryFilters = {}): string[] {
    const { clauses, params } = occurrenceWhere({ from, to, ...filters });
    return (this.database.prepare(`SELECT DISTINCT keys.key FROM occurrences, json_each(occurrences.context_json) keys WHERE ${clauses.join(" AND ")} ORDER BY keys.key LIMIT 100`).all(...params) as Row[]).map((row) => String(row.key));
  }

  operationTrend(operation: string, from: string, to: string, filters: TelemetryFilters = {}): object[] {
    const { where, params } = rangeWhere("hour", hour(from), hour(to), filters);
    const rows = this.database.prepare(`SELECT hour, SUM(call_count) calls, SUM(error_count) errors, SUM(duration_sum) duration_sum, SUM(db_duration_sum) db_duration_sum, GROUP_CONCAT(latencies_json, '|') latency_groups FROM hourly_aggregates WHERE operation = ? AND ${where} GROUP BY hour ORDER BY hour`).all(operation, ...params) as Row[];
    return rows.map((row) => {
      const latencies = String(row.latency_groups ?? "").split("|").flatMap((group) => safeNumbers(group));
      return { hour: row.hour, calls: row.calls, errors: row.errors, errorRate: percent(Number(row.errors), Number(row.calls)), averageMs: ratio(Number(row.duration_sum), Number(row.calls)), p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95), p99: percentile(latencies, 0.99), dbShare: percent(Number(row.db_duration_sum), Number(row.duration_sum)) };
    });
  }

  occurrence(id: string): object | undefined {
    const row = this.database.prepare("SELECT payload_json payload FROM occurrences WHERE id = ?").get(id) as Row | undefined;
    if (!row) return undefined;
    const occurrence = JSON.parse(String(row.payload)) as Occurrence;
    return { ...occurrence, distributedOccurrences: this.trace(occurrence.distributed.traceId) };
  }

  trace(traceId: string): object[] {
    return (this.database.prepare("SELECT payload_json payload FROM occurrences WHERE trace_id = ? ORDER BY started_at").all(traceId) as Row[])
      .map((row) => JSON.parse(String(row.payload)) as object);
  }

  databaseRanking(from: string, to: string, filters: TelemetryFilters = {}): object[] {
    if (this.shortWindow(from, to, filters)) {
      const { where, params } = this.rawWhere(from, to, filters, true);
      return this.database.prepare(`SELECT operation sourceOperation, model || '.' || action operation, COUNT(*) calls, ROUND(SUM(duration_ms), 2) totalMs, ROUND(SUM(duration_ms) / COUNT(*), 2) averageMs, ROUND(MAX(duration_ms), 2) slowestMs FROM database_operations WHERE ${where} GROUP BY operation, model, action ORDER BY totalMs DESC LIMIT 50`).all(...params) as object[];
    }
    const { where, params } = rangeWhere("hour", hour(from), hour(to), filters);
    return this.database.prepare(`SELECT source_operation sourceOperation, model || '.' || action operation, SUM(call_count) calls, ROUND(SUM(duration_sum), 2) totalMs, ROUND(SUM(duration_sum) / SUM(call_count), 2) averageMs, ROUND(MAX(duration_max), 2) slowestMs FROM hourly_database_aggregates WHERE ${where} GROUP BY source_operation, model, action ORDER BY totalMs DESC LIMIT 50`).all(...params) as object[];
  }

  dependencyRanking(from: string, to: string, filters: TelemetryFilters = {}): object[] {
    if (this.shortWindow(from, to, filters)) {
      const { where, params } = this.rawWhere(from, to, filters, true);
      return this.database.prepare(`SELECT operation sourceOperation, host, method, path, COUNT(*) calls, SUM(status = 'error') errors, ROUND(SUM(duration_ms) / COUNT(*), 2) averageMs, ROUND(MAX(duration_ms), 2) slowestMs FROM dependency_operations WHERE ${where} GROUP BY operation, host, method, path ORDER BY calls DESC LIMIT 50`).all(...params) as object[];
    }
    const { where, params } = rangeWhere("hour", hour(from), hour(to), filters);
    return this.database.prepare(`SELECT source_operation sourceOperation, host, method, path, SUM(call_count) calls, SUM(error_count) errors, ROUND(SUM(duration_sum) / SUM(call_count), 2) averageMs, ROUND(MAX(duration_max), 2) slowestMs FROM hourly_dependency_aggregates WHERE ${where} GROUP BY source_operation, host, method, path ORDER BY calls DESC LIMIT 50`).all(...params) as object[];
  }

  dependencyHosts(from: string, to: string, filters: TelemetryFilters = {}): object[] {
    if (this.shortWindow(from, to, filters)) {
      const { where, params } = this.rawWhere(from, to, filters, true);
      return this.database.prepare(`SELECT host, COUNT(*) calls, SUM(status = 'error') errors, ROUND(SUM(duration_ms) / COUNT(*), 2) averageMs, ROUND(MAX(duration_ms), 2) slowestMs, COUNT(DISTINCT operation) operations, COUNT(DISTINCT path) paths FROM dependency_operations WHERE ${where} GROUP BY host ORDER BY calls DESC LIMIT 100`).all(...params) as object[];
    }
    const { where, params } = rangeWhere("hour", hour(from), hour(to), filters);
    return this.database.prepare(`SELECT host, SUM(call_count) calls, SUM(error_count) errors, ROUND(SUM(duration_sum) / SUM(call_count), 2) averageMs, ROUND(MAX(duration_max), 2) slowestMs, COUNT(DISTINCT source_operation) operations, COUNT(DISTINCT path) paths FROM hourly_dependency_aggregates WHERE ${where} GROUP BY host ORDER BY calls DESC LIMIT 100`).all(...params) as object[];
  }

  private readonly rollupCache = new Map<string, { at: number; rows: object[] }>();

  // The rollup parses every event payload in the range, which blocks the single database thread for seconds on wide ranges.
  // Repeat opens inside a minute reuse the result; the window is matched to the nearest 10 minutes, so it can lag by that much.
  eventRollup(from: string, to: string, filters: { service?: string; environment?: string; context?: Array<{ key: string; value: string }>; name?: string } = {}): object[] {
    const key = JSON.stringify([from.slice(0, 15), to.slice(0, 15), filters]);
    const hit = this.rollupCache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.rows;
    const rows = this.eventRollupUncached(from, to, filters);
    if (this.rollupCache.size >= 50) this.rollupCache.clear();
    this.rollupCache.set(key, { at: Date.now(), rows });
    return rows;
  }

  private eventRollupUncached(from: string, to: string, filters: { service?: string; environment?: string; context?: Array<{ key: string; value: string }>; name?: string } = {}): object[] {
    const base: { from: string; to: string; service?: string; environment?: string; context?: Array<{ key: string; value: string }> } = { from, to };
    if (filters.service) base.service = filters.service;
    if (filters.environment) base.environment = filters.environment;
    if (filters.context?.length) base.context = filters.context;
    const { clauses, params } = occurrenceWhere(base);
    const extra: Array<string | number> = [];
    let nameClause = "";
    if (filters.name) { nameClause = " AND json_extract(ev.value, '$.name') LIKE ? ESCAPE '\\'"; extra.push(`%${filters.name.replace(/[\\%_]/g, (match) => `\\${match}`)}%`); }
    return this.database.prepare(`SELECT substr(started_at, 1, 10) day, json_extract(ev.value, '$.name') name, json_extract(ev.value, '$.attributes.provider') provider, json_extract(ev.value, '$.attributes.model') model, json_extract(context_json, '$.jobId') jobId, json_extract(context_json, '$.episodeId') episodeId, COUNT(*) calls, SUM(CASE WHEN json_extract(ev.value, '$.attributes.status') = 'error' THEN 1 ELSE 0 END) errors, ROUND(SUM(CAST(json_extract(ev.value, '$.attributes.ms') AS REAL)), 1) totalMs, SUM(CAST(json_extract(ev.value, '$.attributes.chars') AS REAL)) chars, SUM(CAST(json_extract(ev.value, '$.attributes.tokens') AS REAL)) tokens FROM occurrences, json_each(occurrences.payload_json, '$.events') ev WHERE ${clauses.join(" AND ")}${nameClause} GROUP BY day, name, provider, model, jobId, episodeId ORDER BY day DESC, calls DESC LIMIT 500`).all(...params, ...extra) as object[];
  }

  usage(from: string, to: string, filters: TelemetryFilters & { tenantId?: string } = {}): object[] {
    const { where, params } = rangeWhere("hour", hour(from), hour(to), filters);
    const tenant = filters.tenantId ? " AND tenant_id = ?" : "";
    if (filters.tenantId) params.push(filters.tenantId);
    return this.database.prepare(`SELECT meter, NULLIF(unit, '') unit, service, NULLIF(tenant_id, '') tenantId, SUM(quantity_sum) quantity, SUM(event_count) events, SUM(failure_count) failures, ROUND(SUM(cost_usd_sum), 6) costUsd FROM hourly_meter_aggregates WHERE ${where}${tenant} GROUP BY meter, unit, service, tenant_id ORDER BY quantity DESC`).all(...params) as object[];
  }

  usageBreakdown(from: string, to: string, by: string, filters: TelemetryFilters & { value?: string; meter?: string } = {}): object[] {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(by)) throw new Error("Invalid breakdown key.");
    const { where, params } = rangeWhere("m.timestamp", from, to, { ...(filters.service ? { service: filters.service } : {}), ...(filters.environment ? { environment: filters.environment } : {}) });
    const scoped = where.replace(/(^| AND )(service|environment) =/g, "$1m.$2 =");
    const key = `COALESCE(NULLIF(json_extract(m.attributes_json, '$."${by}"'), ''), NULLIF(json_extract(o.context_json, '$."${by}"'), ''))`;
    const extra: string[] = []; const values: Array<string | number> = [...params];
    if (filters.value) { extra.push(`${key} = ?`); values.push(filters.value); } else extra.push(`${key} IS NOT NULL`);
    if (filters.meter) { extra.push("m.meter = ?"); values.push(filters.meter); }
    return this.database.prepare(`SELECT ${key} "group", m.meter, NULLIF(m.unit, '') unit, m.service, SUM(m.quantity) quantity, COUNT(*) events, SUM(CASE WHEN json_extract(m.attributes_json, '$.ok') IN (0, 'false') THEN 1 ELSE 0 END) failures, ROUND(SUM(CAST(json_extract(m.attributes_json, '$.costUsd') AS REAL)), 6) costUsd, ROUND(SUM(CAST(json_extract(m.attributes_json, '$.ms') AS REAL)), 1) totalMs, MIN(m.timestamp) firstSeen, MAX(m.timestamp) lastSeen FROM meters m LEFT JOIN occurrences o ON o.id = m.occurrence_id WHERE ${scoped} AND ${extra.join(" AND ")} GROUP BY "group", m.meter, m.unit, m.service ORDER BY lastSeen DESC, quantity DESC LIMIT 500`).all(...values) as object[];
  }

  usageTrend(from: string, to: string, filters: TelemetryFilters = {}): object[] {
    const { where, params } = rangeWhere("hour", hour(from), hour(to), filters);
    return this.database.prepare(`SELECT hour, meter, NULLIF(unit, '') unit, SUM(quantity_sum) quantity, SUM(event_count) events FROM hourly_meter_aggregates WHERE ${where} GROUP BY hour, meter, unit ORDER BY hour, meter`).all(...params) as object[];
  }

  usageRows(from: string, to: string, filters: TelemetryFilters = {}): Row[] {
    const { where, params } = rangeWhere("timestamp", from, to, filters);
    return this.database.prepare(`SELECT id, timestamp, service, environment, tenant_id tenantId, meter, unit, quantity, occurrence_id occurrenceId, attributes_json attributes FROM meters WHERE ${where} ORDER BY timestamp`).all(...params) as Row[];
  }

  health(from: string, to: string, filters: TelemetryFilters = {}): object[] {
    const { where, params } = rangeWhere("timestamp", from, to, filters);
    return this.database.prepare(`SELECT service, environment, timestamp, cpu_percent cpuPercent, memory_rss_bytes memoryRssBytes, heap_used_bytes memoryHeapUsedBytes, event_loop_lag_ms eventLoopLagMs, uptime_seconds uptimeSeconds, pid, host_memory_total_bytes hostMemoryTotalBytes, host_memory_free_bytes hostMemoryFreeBytes, host_load_1m hostLoad1m, disk_total_bytes diskTotalBytes, disk_free_bytes diskFreeBytes, restart_detected restartDetected, SUM(restart_detected) OVER (PARTITION BY service, environment ORDER BY timestamp) restartCount FROM health_samples WHERE ${where} ORDER BY timestamp`).all(...params) as object[];
  }

  services(): object[] {
    return this.database.prepare("SELECT service, environment, MAX(lastSeen) lastSeen FROM (SELECT service, environment, started_at lastSeen FROM occurrences UNION ALL SELECT service, environment, timestamp lastSeen FROM meters UNION ALL SELECT service, environment, timestamp lastSeen FROM health_samples) GROUP BY service, environment ORDER BY service, environment").all() as object[];
  }

  // Deleting an occurrence cascades to its database and dependency rows. Without these indexes every deleted
  // occurrence scans both child tables, so retention cleanup took minutes and froze the whole server.
  ensureCleanupIndexes(): void {
    this.database.exec("CREATE INDEX IF NOT EXISTS idx_database_operations_occurrence ON database_operations(occurrence_id); CREATE INDEX IF NOT EXISTS idx_dependency_operations_occurrence ON dependency_operations(occurrence_id);");
  }

  // Same deletes as cleanup(), in small batches with a pause between them so ingestion and dashboard requests keep running.
  async cleanupInBatches(successDays: number, errorDays: number, aggregateDays: number, batchSize = 500): Promise<void> {
    const cutoff = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 20));
    const batched = async (table: string, column: string, extra: string, value: string) => {
      const statement = this.database.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${extra}${column} < ? LIMIT ${batchSize})`);
      for (;;) { const { changes } = statement.run(value); if (changes < batchSize) return; await pause(); }
    };
    await batched("occurrences", "started_at", "status = 'success' AND ", cutoff(successDays));
    await batched("occurrences", "started_at", "status = 'error' AND ", cutoff(errorDays));
    await batched("hourly_aggregates", "hour", "", cutoff(aggregateDays));
    await batched("hourly_database_aggregates", "hour", "", cutoff(aggregateDays));
    await batched("hourly_dependency_aggregates", "hour", "", cutoff(aggregateDays));
    await batched("health_samples", "timestamp", "", cutoff(aggregateDays));
  }

  cleanup(successDays: number, errorDays: number, aggregateDays: number): void {
    const cutoff = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.database.prepare("DELETE FROM occurrences WHERE status = 'success' AND started_at < ?").run(cutoff(successDays));
      this.database.prepare("DELETE FROM occurrences WHERE status = 'error' AND started_at < ?").run(cutoff(errorDays));
      this.database.prepare("DELETE FROM hourly_aggregates WHERE hour < ?").run(cutoff(aggregateDays));
      this.database.prepare("DELETE FROM hourly_database_aggregates WHERE hour < ?").run(cutoff(aggregateDays));
      this.database.prepare("DELETE FROM hourly_dependency_aggregates WHERE hour < ?").run(cutoff(aggregateDays));
      this.database.prepare("DELETE FROM health_samples WHERE timestamp < ?").run(cutoff(aggregateDays));
      this.database.exec("COMMIT");
    } catch (error) { this.database.exec("ROLLBACK"); throw error; }
  }

  private insertOccurrence(value: Occurrence): void {
    const requestStatus = value.request?.statusCode ?? 0;
    const inserted = this.database.prepare("INSERT OR IGNORE INTO occurrences (id, operation, started_at, duration_ms, status, service, environment, trace_id, span_id, parent_id, context_json, error_json, db_duration_ms, request_status, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(value.id, value.operation, value.startedAt, value.durationMs, value.status, value.service, value.environment, value.distributed.traceId, value.distributed.spanId, value.distributed.parentId ?? null, JSON.stringify(value.context), value.error ? JSON.stringify(value.error) : null, value.database.totalDurationMs, requestStatus, JSON.stringify(value));
    if (!inserted.changes) return;
    const dbStatement = this.database.prepare("INSERT INTO database_operations (id, occurrence_id, operation, service, started_at, model, action, duration_ms, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const item of value.database.operations) dbStatement.run(item.id, value.id, value.operation, value.service, value.startedAt, item.model, item.action, item.durationMs, item.status);
    const dependencyStatement = this.database.prepare("INSERT INTO dependency_operations (id, occurrence_id, operation, service, started_at, host, method, path, duration_ms, status, status_code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const item of value.dependencies) dependencyStatement.run(item.id, value.id, value.operation, value.service, value.startedAt, item.host, item.method, item.path, item.durationMs, item.status, item.statusCode ?? null);
    this.upsertAggregate(value);
    this.upsertChildAggregates(value);
  }

  private upsertAggregate(value: Occurrence): void {
    const hour = `${value.startedAt.slice(0, 13)}:00:00.000Z`;
    const current = this.database.prepare("SELECT latencies_json latencies, call_count callCount FROM hourly_aggregates WHERE hour = ? AND service = ? AND environment = ? AND operation = ?").get(hour, value.service, value.environment, value.operation) as Row | undefined;
    const latencies = current ? safeNumbers(String(current.latencies)) : [];
    if (latencies.length < 2048) latencies.push(value.durationMs);
    else if (Math.random() < latencies.length / (Number(current?.callCount ?? 0) + 1)) latencies[Math.floor(Math.random() * latencies.length)] = value.durationMs;
    this.database.prepare(`INSERT INTO hourly_aggregates (hour, service, environment, operation, call_count, error_count, unauthorized_count, duration_sum, db_duration_sum, latencies_json) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?) ON CONFLICT(hour, service, environment, operation) DO UPDATE SET call_count=call_count+1, error_count=error_count+excluded.error_count, unauthorized_count=unauthorized_count+excluded.unauthorized_count, duration_sum=duration_sum+excluded.duration_sum, db_duration_sum=db_duration_sum+excluded.db_duration_sum, latencies_json=excluded.latencies_json`).run(hour, value.service, value.environment, value.operation, value.status === "error" ? 1 : 0, value.request?.statusCode === 401 || value.request?.statusCode === 403 ? 1 : 0, value.durationMs, value.database.totalDurationMs, JSON.stringify(latencies));
  }

  private insertMeter(value: UsageEvent): void {
    const inserted = this.database.prepare("INSERT OR IGNORE INTO meters (id, occurrence_id, timestamp, service, environment, tenant_id, meter, unit, quantity, attributes_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(value.id, value.occurrenceId, value.timestamp, value.service, value.environment, value.tenantId ?? null, value.meter, value.unit ?? null, value.quantity, JSON.stringify(value.attributes));
    if (!inserted.changes) return;
    const hour = `${value.timestamp.slice(0, 13)}:00:00.000Z`;
    const failed = [0, "false", false].includes(value.attributes.ok as never) ? 1 : 0; const cost = Number(value.attributes.costUsd); const costUsd = Number.isFinite(cost) ? cost : 0;
    this.database.prepare("INSERT INTO hourly_meter_aggregates (hour, service, environment, tenant_id, meter, unit, quantity_sum, event_count, failure_count, cost_usd_sum) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?) ON CONFLICT(hour, service, environment, tenant_id, meter, unit) DO UPDATE SET quantity_sum=quantity_sum+excluded.quantity_sum, event_count=event_count+1, failure_count=failure_count+excluded.failure_count, cost_usd_sum=cost_usd_sum+excluded.cost_usd_sum").run(hour, value.service, value.environment, value.tenantId ?? "", value.meter, value.unit ?? "", value.quantity, failed, costUsd);
  }

  private insertHealth(value: HealthSample): void {
    const previous = this.database.prepare("SELECT pid, uptime_seconds uptime FROM health_samples WHERE service = ? AND environment = ? ORDER BY timestamp DESC LIMIT 1").get(value.service, value.environment) as Row | undefined;
    const restarted = previous && (Number(previous.pid) !== value.pid || Number(previous.uptime) > value.uptimeSeconds) ? 1 : 0;
    this.database.prepare("INSERT OR IGNORE INTO health_samples (id, service, environment, timestamp, cpu_percent, memory_rss_bytes, heap_used_bytes, event_loop_lag_ms, uptime_seconds, pid, host_memory_total_bytes, host_memory_free_bytes, host_load_1m, disk_total_bytes, disk_free_bytes, restart_detected) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(value.id, value.service, value.environment, value.timestamp, value.cpuPercent, value.memoryRssBytes, value.memoryHeapUsedBytes, value.eventLoopLagMs, value.uptimeSeconds, value.pid, value.hostMemoryTotalBytes ?? 0, value.hostMemoryFreeBytes ?? 0, value.hostLoad1m ?? 0, value.diskTotalBytes ?? null, value.diskFreeBytes ?? null, restarted);
  }

  private upsertChildAggregates(value: Occurrence): void {
    const hour = `${value.startedAt.slice(0, 13)}:00:00.000Z`;
    const db = this.database.prepare("INSERT INTO hourly_database_aggregates (hour, service, environment, source_operation, model, action, call_count, error_count, duration_sum, duration_max) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?) ON CONFLICT(hour, service, environment, source_operation, model, action) DO UPDATE SET call_count=call_count+1, error_count=error_count+excluded.error_count, duration_sum=duration_sum+excluded.duration_sum, duration_max=MAX(duration_max, excluded.duration_max)");
    for (const item of value.database.operations) db.run(hour, value.service, value.environment, value.operation, item.model, item.action, item.status === "error" ? 1 : 0, item.durationMs, item.durationMs);
    const dependency = this.database.prepare("INSERT INTO hourly_dependency_aggregates (hour, service, environment, source_operation, host, method, path, call_count, error_count, duration_sum, duration_max) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?) ON CONFLICT(hour, service, environment, source_operation, host, method, path) DO UPDATE SET call_count=call_count+1, error_count=error_count+excluded.error_count, duration_sum=duration_sum+excluded.duration_sum, duration_max=MAX(duration_max, excluded.duration_max)");
    for (const item of value.dependencies) dependency.run(hour, value.service, value.environment, value.operation, item.host, item.method, item.path, item.status === "error" ? 1 : 0, item.durationMs, item.durationMs);
  }

  private migrate(): void {
    this.database.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    this.applyMigration(1, () => this.createBaseSchema());
    this.applyMigration(2, () => this.createAggregateSchema());
    this.applyMigration(3, () => this.createOperationsSchema());
    this.applyMigration(4, () => this.database.exec("ALTER TABLE ingestion_keys ADD COLUMN scopes TEXT NOT NULL DEFAULT 'ingest'"));
    this.applyMigration(5, () => {
      this.database.exec("ALTER TABLE hourly_meter_aggregates ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0; ALTER TABLE hourly_meter_aggregates ADD COLUMN cost_usd_sum REAL NOT NULL DEFAULT 0");
      this.database.exec(`UPDATE hourly_meter_aggregates SET failure_count = COALESCE((SELECT SUM(CASE WHEN json_extract(m.attributes_json, '$.ok') IN (0, 'false') THEN 1 ELSE 0 END) FROM meters m WHERE substr(m.timestamp, 1, 13) || ':00:00.000Z' = hourly_meter_aggregates.hour AND m.service = hourly_meter_aggregates.service AND m.environment = hourly_meter_aggregates.environment AND COALESCE(m.tenant_id, '') = hourly_meter_aggregates.tenant_id AND m.meter = hourly_meter_aggregates.meter AND COALESCE(m.unit, '') = hourly_meter_aggregates.unit), 0), cost_usd_sum = COALESCE((SELECT SUM(CAST(json_extract(m.attributes_json, '$.costUsd') AS REAL)) FROM meters m WHERE substr(m.timestamp, 1, 13) || ':00:00.000Z' = hourly_meter_aggregates.hour AND m.service = hourly_meter_aggregates.service AND m.environment = hourly_meter_aggregates.environment AND COALESCE(m.tenant_id, '') = hourly_meter_aggregates.tenant_id AND m.meter = hourly_meter_aggregates.meter AND COALESCE(m.unit, '') = hourly_meter_aggregates.unit), 0)`);
    });
  }

  private createOperationsSchema(): void {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','user')), status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')), must_change_password INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE, csrf_token TEXT NOT NULL, created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, expires_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE TABLE IF NOT EXISTS auth_tokens (id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE, email TEXT, role TEXT, kind TEXT NOT NULL CHECK(kind IN ('setup','invite','reset')), token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);
      CREATE INDEX IF NOT EXISTS idx_auth_tokens_hash ON auth_tokens(token_hash);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, secret_cipher TEXT, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ingestion_keys (id TEXT PRIMARY KEY, name TEXT NOT NULL, key_prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT);
      CREATE INDEX IF NOT EXISTS idx_ingestion_keys_hash ON ingestion_keys(key_hash);
      CREATE TABLE IF NOT EXISTS audit_log (id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE SET NULL, event TEXT NOT NULL, ip TEXT, details_json TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at DESC);
      CREATE TABLE IF NOT EXISTS alert_state (key TEXT PRIMARY KEY, active INTEGER NOT NULL DEFAULT 0, last_sent_at TEXT, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS backup_runs (id TEXT PRIMARY KEY, filename TEXT NOT NULL, status TEXT NOT NULL, size_bytes INTEGER, error TEXT, created_at TEXT NOT NULL, completed_at TEXT);
      CREATE INDEX IF NOT EXISTS idx_backup_created ON backup_runs(created_at DESC);
    `);
  }

  schemaVersion(): number {
    const row = this.database.prepare("SELECT COALESCE(MAX(version), 0) version FROM schema_migrations").get() as Row;
    return Number(row.version);
  }

  private applyMigration(version: number, migration: () => void): void {
    const found = this.database.prepare("SELECT 1 found FROM schema_migrations WHERE version = ?").get(version);
    if (found) return;
    this.database.exec("BEGIN IMMEDIATE");
    try {
      migration();
      this.database.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(version, new Date().toISOString());
      this.database.exec("COMMIT");
    } catch (error) { this.database.exec("ROLLBACK"); throw error; }
  }

  private createBaseSchema(): void {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS occurrences (id TEXT PRIMARY KEY, operation TEXT NOT NULL, started_at TEXT NOT NULL, duration_ms REAL NOT NULL, status TEXT NOT NULL, service TEXT NOT NULL, environment TEXT NOT NULL, trace_id TEXT NOT NULL, span_id TEXT NOT NULL, parent_id TEXT, context_json TEXT NOT NULL, error_json TEXT, db_duration_ms REAL NOT NULL DEFAULT 0, request_status INTEGER NOT NULL DEFAULT 0, payload_json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_occurrences_time ON occurrences(started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_occurrences_operation_time ON occurrences(operation, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_occurrences_service_time ON occurrences(service, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_occurrences_status_time ON occurrences(status, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_occurrences_trace ON occurrences(trace_id);
      CREATE TABLE IF NOT EXISTS hourly_aggregates (hour TEXT NOT NULL, service TEXT NOT NULL, environment TEXT NOT NULL, operation TEXT NOT NULL, call_count INTEGER NOT NULL, error_count INTEGER NOT NULL, unauthorized_count INTEGER NOT NULL, duration_sum REAL NOT NULL, db_duration_sum REAL NOT NULL, latencies_json TEXT NOT NULL, PRIMARY KEY(hour, service, environment, operation));
      CREATE INDEX IF NOT EXISTS idx_hourly_aggregates_hour ON hourly_aggregates(hour);
      CREATE TABLE IF NOT EXISTS meters (id TEXT PRIMARY KEY, occurrence_id TEXT NOT NULL, timestamp TEXT NOT NULL, service TEXT NOT NULL, environment TEXT NOT NULL, tenant_id TEXT, meter TEXT NOT NULL, unit TEXT, quantity REAL NOT NULL, attributes_json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_meters_time ON meters(timestamp);
      CREATE INDEX IF NOT EXISTS idx_meters_tenant_time ON meters(tenant_id, timestamp);
      CREATE INDEX IF NOT EXISTS idx_meters_name_time ON meters(meter, timestamp);
      CREATE TABLE IF NOT EXISTS database_operations (id TEXT PRIMARY KEY, occurrence_id TEXT NOT NULL REFERENCES occurrences(id) ON DELETE CASCADE, operation TEXT NOT NULL, service TEXT NOT NULL, started_at TEXT NOT NULL, model TEXT NOT NULL, action TEXT NOT NULL, duration_ms REAL NOT NULL, status TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_database_operations_time ON database_operations(started_at);
      CREATE TABLE IF NOT EXISTS dependency_operations (id TEXT PRIMARY KEY, occurrence_id TEXT NOT NULL REFERENCES occurrences(id) ON DELETE CASCADE, operation TEXT NOT NULL, service TEXT NOT NULL, started_at TEXT NOT NULL, host TEXT NOT NULL, method TEXT NOT NULL, path TEXT NOT NULL, duration_ms REAL NOT NULL, status TEXT NOT NULL, status_code INTEGER);
      CREATE INDEX IF NOT EXISTS idx_dependency_operations_time ON dependency_operations(started_at);
      CREATE TABLE IF NOT EXISTS health_samples (id TEXT PRIMARY KEY, service TEXT NOT NULL, environment TEXT NOT NULL, timestamp TEXT NOT NULL, cpu_percent REAL NOT NULL, memory_rss_bytes INTEGER NOT NULL, heap_used_bytes INTEGER NOT NULL, event_loop_lag_ms REAL NOT NULL, uptime_seconds REAL NOT NULL, pid INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_health_samples_service_time ON health_samples(service, timestamp);
    `);
  }

  private createAggregateSchema(): void {
    const healthColumns = new Set((this.database.prepare("PRAGMA table_info(health_samples)").all() as Row[]).map((row) => String(row.name)));
    const additions: Array<[string, string]> = [
      ["host_memory_total_bytes", "INTEGER NOT NULL DEFAULT 0"], ["host_memory_free_bytes", "INTEGER NOT NULL DEFAULT 0"],
      ["host_load_1m", "REAL NOT NULL DEFAULT 0"], ["disk_total_bytes", "INTEGER"], ["disk_free_bytes", "INTEGER"],
      ["restart_detected", "INTEGER NOT NULL DEFAULT 0"],
    ];
    for (const [column, definition] of additions) if (!healthColumns.has(column)) this.database.exec(`ALTER TABLE health_samples ADD COLUMN ${column} ${definition}`);
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS hourly_meter_aggregates (hour TEXT NOT NULL, service TEXT NOT NULL, environment TEXT NOT NULL, tenant_id TEXT NOT NULL, meter TEXT NOT NULL, unit TEXT NOT NULL, quantity_sum REAL NOT NULL, event_count INTEGER NOT NULL, PRIMARY KEY(hour, service, environment, tenant_id, meter, unit));
      CREATE INDEX IF NOT EXISTS idx_hourly_meter_hour ON hourly_meter_aggregates(hour);
      CREATE TABLE IF NOT EXISTS hourly_database_aggregates (hour TEXT NOT NULL, service TEXT NOT NULL, environment TEXT NOT NULL, source_operation TEXT NOT NULL, model TEXT NOT NULL, action TEXT NOT NULL, call_count INTEGER NOT NULL, error_count INTEGER NOT NULL, duration_sum REAL NOT NULL, duration_max REAL NOT NULL, PRIMARY KEY(hour, service, environment, source_operation, model, action));
      CREATE INDEX IF NOT EXISTS idx_hourly_database_hour ON hourly_database_aggregates(hour);
      CREATE TABLE IF NOT EXISTS hourly_dependency_aggregates (hour TEXT NOT NULL, service TEXT NOT NULL, environment TEXT NOT NULL, source_operation TEXT NOT NULL, host TEXT NOT NULL, method TEXT NOT NULL, path TEXT NOT NULL, call_count INTEGER NOT NULL, error_count INTEGER NOT NULL, duration_sum REAL NOT NULL, duration_max REAL NOT NULL, PRIMARY KEY(hour, service, environment, source_operation, host, method, path));
      CREATE INDEX IF NOT EXISTS idx_hourly_dependency_hour ON hourly_dependency_aggregates(hour);
      INSERT OR IGNORE INTO hourly_meter_aggregates SELECT substr(timestamp, 1, 13) || ':00:00.000Z', service, environment, COALESCE(tenant_id, ''), meter, COALESCE(unit, ''), SUM(quantity), COUNT(*) FROM meters GROUP BY 1, service, environment, tenant_id, meter, unit;
      INSERT OR IGNORE INTO hourly_database_aggregates SELECT substr(started_at, 1, 13) || ':00:00.000Z', service, '', operation, model, action, COUNT(*), SUM(CASE WHEN status='error' THEN 1 ELSE 0 END), SUM(duration_ms), MAX(duration_ms) FROM database_operations GROUP BY 1, service, operation, model, action;
      INSERT OR IGNORE INTO hourly_dependency_aggregates SELECT substr(started_at, 1, 13) || ':00:00.000Z', service, '', operation, host, method, path, COUNT(*), SUM(CASE WHEN status='error' THEN 1 ELSE 0 END), SUM(duration_ms), MAX(duration_ms) FROM dependency_operations GROUP BY 1, service, operation, host, method, path;
    `);
  }
}


function occurrenceWhere(filters: { from: string; to: string; service?: string; environment?: string; operation?: string; status?: string; q?: string; context?: Array<{ key: string; value: string }> }): { clauses: string[]; params: Array<string | number> } {
  const clauses = ["started_at >= ?", "started_at <= ?"];
  const params: Array<string | number> = [filters.from, filters.to];
  for (const [column, value] of [["service", filters.service], ["environment", filters.environment], ["operation", filters.operation], ["status", filters.status]] as const) if (value) { clauses.push(`${column} = ?`); params.push(value); }
  if (filters.q) { const escaped = `%${filters.q.replace(/[\\%_]/g, (match) => `\\${match}`)}%`; clauses.push("(operation LIKE ? ESCAPE '\\' OR error_json LIKE ? ESCAPE '\\' OR context_json LIKE ? ESCAPE '\\')"); params.push(escaped, escaped, escaped); }
  for (const pair of filters.context ?? []) { clauses.push("CAST(json_extract(context_json, ?) AS TEXT) = ?"); params.push(`$.${pair.key}`, pair.value); }
  return { clauses, params };
}
function safeNumbers(json: string): number[] { try { const value = JSON.parse(json); return Array.isArray(value) ? value.filter((item): item is number => typeof item === "number") : []; } catch { return []; } }
function rangeWhere(column: string, from: string, to: string, filters: TelemetryFilters): { where: string; params: Array<string | number> } {
  const clauses = [`${column} >= ?`, `${column} <= ?`];
  const params: Array<string | number> = [from, to];
  if (filters.service) { clauses.push("service = ?"); params.push(filters.service); }
  if (filters.environment) { clauses.push("environment = ?"); params.push(filters.environment); }
  return { where: clauses.join(" AND "), params };
}
const SHORT_WINDOW_MS = 3_600_000 + 60_000;
const RAW_ROW_LIMIT = 250_000;
function hour(value: string): string { return `${value.slice(0, 13)}:00:00.000Z`; }
function ratio(top: number, bottom: number): number { return bottom ? Math.round((top / bottom) * 100) / 100 : 0; }
function percent(top: number, bottom: number): number { return Math.round(ratio(top, bottom) * 10_000) / 100; }
function percentile(values: number[], quantile: number): number { if (!values.length) return 0; values.sort((a, b) => a - b); return Math.round((values[Math.ceil(quantile * values.length) - 1] ?? 0) * 100) / 100; }
function hydrateListRow(row: Row): object { return { ...row, context: JSON.parse(String(row.context)), error: row.error ? JSON.parse(String(row.error)) : undefined }; }
