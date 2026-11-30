import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { findProductRelease, verifyBackupOffThread } from "../apps/server/src/operations.js";

describe("update detection", () => {
  it("selects and normalizes the core package release", () => {
    expect(findProductRelease([
      { tag_name: "@bazokhan/sightglass-prisma@0.1.1", html_url: "https://example.test/prisma" },
      { tag_name: "@bazokhan/sightglass-core@0.1.1", html_url: "https://example.test/core" },
    ])).toEqual({ version: "0.1.1", url: "https://example.test/core" });
  });

  it("supports a conventional product release tag", () => {
    expect(findProductRelease([{ tag_name: "v1.2.3" }])).toEqual({ version: "1.2.3" });
  });
});

describe("backup verification", () => {
  const build = (path: string, rows: number) => {
    const database = new DatabaseSync(path);
    database.exec("CREATE TABLE schema_migrations (id INTEGER); INSERT INTO schema_migrations VALUES (1); CREATE TABLE filler (id INTEGER PRIMARY KEY, payload TEXT)");
    database.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${rows}) INSERT INTO filler SELECT i, hex(randomblob(200)) FROM n`);
    database.close();
  };

  it("accepts a valid backup and keeps the event loop responsive while verifying", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sightglass-verify-"));
    try {
      const path = join(directory, "ok.sqlite");
      build(path, 400_000);
      let worst = 0; let last = performance.now();
      const timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last - 10); last = now; }, 10);
      await verifyBackupOffThread(path);
      clearInterval(timer);
      expect(worst).toBeLessThan(150);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("rejects a file that is not a Sightglass backup", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sightglass-verify-"));
    try {
      const notSightglass = join(directory, "other.sqlite");
      const database = new DatabaseSync(notSightglass); database.exec("CREATE TABLE other (id INTEGER)"); database.close();
      await expect(verifyBackupOffThread(notSightglass)).rejects.toThrow();
      const garbage = join(directory, "garbage.sqlite"); writeFileSync(garbage, "this is not a database file".repeat(500));
      await expect(verifyBackupOffThread(garbage)).rejects.toThrow();
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});
