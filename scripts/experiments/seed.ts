import { rmSync } from "node:fs";
import { Store } from "../../apps/server/src/database.js";
const N = Number(process.env.N ?? 600000); const DAYS = Number(process.env.DAYS ?? 40); const path = process.env.DB ?? "/tmp/sgx/big.sqlite";
for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
const store = new Store(path); const db = store.database; const t = Date.now();
db.exec("BEGIN");
db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${N})
INSERT INTO occurrences (id, operation, started_at, duration_ms, status, service, environment, trace_id, span_id, parent_id, context_json, error_json, db_duration_ms, request_status, payload_json)
SELECT 'o'||i, 'op'||(i%90), strftime('%Y-%m-%dT%H:%M:%fZ','now',(-(${DAYS}*i/${N}.0))||' days'), 10+(i%500), CASE WHEN i%17=0 THEN 'error' ELSE 'success' END, 'svc'||(i%3), 'production', 't'||i, 's'||i, NULL, '{}', NULL, 5, 200, '{"x":"'||hex(randomblob(150))||'"}' FROM n`);
db.exec(`INSERT INTO database_operations (id, occurrence_id, operation, service, started_at, model, action, duration_ms, status)
SELECT id||'d1', id, operation, service, started_at, 'm'||(CAST(substr(id,2) AS INTEGER)%20), 'find', 2, 'success' FROM occurrences UNION ALL SELECT id||'d2', id, operation, service, started_at, 'm', 'update', 3, 'success' FROM occurrences`);
db.exec(`INSERT INTO dependency_operations (id, occurrence_id, operation, service, started_at, host, method, path, duration_ms, status, status_code)
SELECT id||'p1', id, operation, service, started_at, 'h'||(CAST(substr(id,2) AS INTEGER)%5), 'GET', '/x', 4, 'success', 200 FROM occurrences`);
db.exec("COMMIT");
// hourly aggregates, so the long-window path has data to compare with
db.exec(`INSERT INTO hourly_aggregates (hour, service, environment, operation, call_count, error_count, unauthorized_count, duration_sum, db_duration_sum, latencies_json)
SELECT strftime('%Y-%m-%dT%H:00:00.000Z', started_at), service, environment, operation, COUNT(*), SUM(status='error'), 0, SUM(duration_ms), SUM(db_duration_ms), '[]' FROM occurrences GROUP BY 1,2,3,4`);
console.log("seeded", Date.now() - t, "ms", db.prepare("select count(*) c, min(started_at) a, max(started_at) b from occurrences").get());
