import { Store } from "../../apps/server/src/database.js";
import { verifyBackup } from "../../apps/server/src/operations.js";
import { backup } from "node:sqlite";
import { copyFileSync, rmSync } from "node:fs";
const scenario = process.argv[2]!;
const src = process.argv[3] ?? "/tmp/sgx/big.sqlite";
const path = `/tmp/sgx/run-${scenario}.sqlite`;
rmSync(path, { force: true }); rmSync(path + "-wal", { force: true }); rmSync(path + "-shm", { force: true });
copyFileSync(src, path);
const store = new Store(path);
let last = performance.now(); let max = 0; let over100 = 0; let sumOver = 0;
const timer = setInterval(() => { const now = performance.now(); const gap = now - last - 10; if (gap > max) max = gap; if (gap > 100) { over100++; sumOver += gap; } last = now; }, 10);
const run = async (label: string, fn: () => unknown | Promise<unknown>) => {
  max = 0; over100 = 0; sumOver = 0; last = performance.now();
  await new Promise((r) => setTimeout(r, 50)); max = 0; over100 = 0; last = performance.now();
  const t = performance.now(); await fn(); const wall = performance.now() - t;
  await new Promise((r) => setTimeout(r, 30));
  console.log(JSON.stringify({ scenario, label, wallMs: Math.round(wall), maxLoopBlockMs: Math.round(max), blocksOver100ms: over100 }));
};
if (scenario === "services") await run("services()", () => store.services());
if (scenario === "indexes") await run("ensureCleanupIndexes", () => store.ensureCleanupIndexes());
if (scenario === "cleanup") { store.ensureCleanupIndexes(); await run("cleanupInBatches(7,30,365)", () => store.cleanupInBatches(7, 30, 365)); }
if (scenario === "backup") { const out = path + ".bak"; rmSync(out, { force: true }); await run("backup()", () => backup(store.database, out)); await run("verifyBackup()", () => verifyBackup(out)); }
clearInterval(timer);
