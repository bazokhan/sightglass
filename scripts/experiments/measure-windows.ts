import { copyFileSync, rmSync } from "node:fs";
import { Store } from "../../apps/server/src/database.js";
const src = process.argv[2] ?? "/tmp/sgx/recent.sqlite"; const path = "/tmp/sgx/windows-run.sqlite";
for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
copyFileSync(src, path);
const store = new Store(path); const now = Date.now();
const rss = () => Math.round(process.memoryUsage().rss / 1048576);
const base = rss();
for (const minutes of [5, 60]) {
  const from = new Date(now - minutes * 60_000).toISOString(); const to = new Date(now).toISOString();
  for (const [name, fn] of [["summary", () => store.summary(from, to)], ["trend", () => store.trend(from, to)], ["databaseRanking", () => store.databaseRanking(from, to)], ["dependencyRanking", () => store.dependencyRanking(from, to)], ["dependencyHosts", () => store.dependencyHosts(from, to)], ["summary+service", () => store.summary(from, to, { service: "svc1", environment: "production" })], ["databaseRanking+env", () => store.databaseRanking(from, to, { environment: "production" })]] as const) {
    const t = performance.now(); const result = fn() as unknown[]; const ms = Math.round(performance.now() - t);
    console.log(JSON.stringify({ windowMin: minutes, call: name, wallMs: ms, rows: result.length, rssMB: rss(), rssAboveStartMB: rss() - base }));
  }
}
