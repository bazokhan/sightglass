import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Store } from "../apps/server/src/database.js";

let processHandle: ChildProcess; let origin: string; let directory: string; let cookie = ""; let csrf = "";

beforeAll(async () => {
  const port = await availablePort(); origin = `http://127.0.0.1:${port}`; directory = mkdtempSync(join(tmpdir(), "sightglass-http-"));
  const path = join(directory, "test.sqlite"); const seed = new Store(path); const token = "test-setup-token"; const timestamp = new Date().toISOString(); seed.database.prepare("INSERT INTO auth_tokens (id,kind,token_hash,created_at,expires_at) VALUES (?,'setup',?,?,?)").run(randomUUID(), createHash("sha256").update(token).digest("hex"), timestamp, new Date(Date.now() + 60_000).toISOString()); seed.database.close();
  processHandle = spawn(process.execPath, ["--import", "tsx", "apps/server/src/index.ts"], { cwd: process.cwd(), env: { ...process.env, SIGHTGLASS_PORT: String(port), SIGHTGLASS_DATABASE_PATH: path, SIGHTGLASS_API_KEY: "test-key", SIGHTGLASS_DASHBOARD_PATH: join(directory, "no-dashboard"), SIGHTGLASS_INSECURE_HTTP: "true", SIGHTGLASS_SECRET: "test-secret" }, stdio: "ignore" });
  for (let attempt = 0; attempt < 200; attempt += 1) { try { if ((await fetch(`${origin}/healthz`)).ok) return; } catch { /* server is starting */ } await new Promise((resolve) => setTimeout(resolve, 50)); }
  throw new Error("Sightglass test server did not start");
}, 15_000);

beforeAll(async () => { const response = await fetch(`${origin}/api/v1/auth/setup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "test-setup-token", email: "admin@example.com", password: "a-strong-test-password" }) }); expect(response.status).toBe(201); cookie = response.headers.get("set-cookie")?.split(";")[0] ?? ""; csrf = String((await response.json() as { csrfToken: string }).csrfToken); }, 15_000);

afterAll(async () => { if (processHandle && !processHandle.killed) await new Promise<void>((resolve) => { processHandle.once("exit", () => resolve()); processHandle.kill(); }); rmSync(directory, { recursive: true, force: true }); });

describe("HTTP server", () => {
  it("serves health and protects ingestion", async () => {
    expect(await (await fetch(`${origin}/healthz`)).json()).toEqual({ status: "ok" });
    expect((await fetch(`${origin}/api/v1/ingest`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ protocol: 1, occurrences: [], meters: [], health: [] }) })).status).toBe(401);
    expect((await fetch(`${origin}/api/v1/summary`)).status).toBe(401);
  });

  it("validates and accepts authenticated versioned batches", async () => {
    const accepted = await fetch(`${origin}/api/v1/ingest`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer test-key" }, body: JSON.stringify({ protocol: 1, occurrences: [], meters: [], health: [] }) });
    expect(accepted.status).toBe(202); expect(await accepted.json()).toEqual({ accepted: { occurrences: 0, meters: 0, health: 0 } });
    const invalid = await fetch(`${origin}/api/v1/ingest`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer test-key" }, body: JSON.stringify({ protocol: 9, occurrences: [], meters: [], health: [] }) });
    expect(invalid.status).toBe(400); expect(Array.isArray(await (await fetch(`${origin}/api/v1/summary`, { headers: { cookie } })).json())).toBe(true);
    expect(Array.isArray(await (await fetch(`${origin}/api/v1/trend?service=missing&environment=test`, { headers: { cookie } })).json())).toBe(true);
    expect(Array.isArray(await (await fetch(`${origin}/api/v1/usage/trend?service=missing`, { headers: { cookie } })).json())).toBe(true);
  });

  it("scopes keys: read keys read without a session, ingest-only keys cannot, and reads never reach auth or admin routes", async () => {
    const create = async (scopes?: string[]) => String(((await (await fetch(`${origin}/api/v1/admin/ingestion-keys`, { method: "POST", headers: { cookie, "content-type": "application/json", "x-csrf-token": csrf }, body: JSON.stringify({ name: "scoped", ...(scopes ? { scopes } : {}) }) })).json()) as { key: string }).key);
    const ingestOnly = await create(); const readKey = await create(["ingest", "read"]); const readOnly = await create(["read"]);
    const get = (path: string, key?: string) => fetch(`${origin}${path}`, { headers: key ? { authorization: `Bearer ${key}` } : {} });
    expect((await get("/api/v1/summary", readKey)).status).toBe(200);
    expect((await get("/api/v1/meta", readOnly)).status).toBe(200);
    expect((await get("/api/v1/summary", ingestOnly)).status).toBe(401);
    expect((await get("/api/v1/summary", "test-key")).status).toBe(401);
    expect((await get("/api/v1/summary", "sg_not-a-real-key")).status).toBe(401);
    expect((await get("/api/v1/admin/overview", readKey)).status).toBe(401);
    expect((await get("/api/v1/auth/me", readKey)).status).toBe(401);
    expect((await fetch(`${origin}/api/v1/ingest`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readOnly}` }, body: JSON.stringify({ protocol: 1, occurrences: [], meters: [], health: [] }) })).status).toBe(401);
    expect((await fetch(`${origin}/api/v1/ingest`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readKey}` }, body: JSON.stringify({ protocol: 1, occurrences: [], meters: [], health: [] }) })).status).toBe(202);
    const denied = await get("/api/v1/summary", ingestOnly); expect(JSON.stringify(await denied.json())).not.toContain(ingestOnly);
    const listed = await (await fetch(`${origin}/api/v1/admin/ingestion-keys`, { headers: { cookie } })).json() as Array<{ prefix: string; scopes: string[] }>;
    expect(listed.find((item) => readKey.startsWith(item.prefix))?.scopes).toEqual(["ingest", "read"]);
    expect(listed.find((item) => ingestOnly.startsWith(item.prefix))?.scopes).toEqual(["ingest"]);
    const bad = await fetch(`${origin}/api/v1/admin/ingestion-keys`, { method: "POST", headers: { cookie, "content-type": "application/json", "x-csrf-token": csrf }, body: JSON.stringify({ name: "bad", scopes: ["admin"] }) });
    expect(bad.status).toBe(400);
    const id = (await (await fetch(`${origin}/api/v1/admin/overview`, { headers: { cookie } })).json() as { ingestionKeys: Array<{ id: string; prefix: string }> }).ingestionKeys.find((item) => ingestOnly.startsWith(item.prefix))!.id;
    expect((await fetch(`${origin}/api/v1/admin/ingestion-keys/${id}`, { method: "PATCH", headers: { cookie, "content-type": "application/json", "x-csrf-token": csrf }, body: JSON.stringify({ scopes: ["ingest", "read"] }) })).status).toBe(204);
    expect((await get("/api/v1/summary", ingestOnly)).status).toBe(200);
    const overview = JSON.stringify(await (await fetch(`${origin}/api/v1/admin/overview`, { headers: { cookie } })).json());
    expect(overview).not.toContain(readKey);
    const audit = new Store(join(directory, "test.sqlite")); const events = audit.database.prepare("SELECT details_json details FROM audit_log WHERE event = 'api_key.used'").all() as Array<{ details: string }>; audit.database.close();
    expect(events.some((row) => row.details.includes('"scope":"read"'))).toBe(true); expect(events.some((row) => row.details.includes('"scope":"ingest"'))).toBe(true); expect(JSON.stringify(events)).not.toContain(readKey);
  });

  it("signs a read key into a read-only viewer session and revokes it with the key", async () => {
    const created = await (await fetch(`${origin}/api/v1/admin/ingestion-keys`, { method: "POST", headers: { cookie, "content-type": "application/json", "x-csrf-token": csrf }, body: JSON.stringify({ name: "verifier", scopes: ["read"] }) })).json() as { key: string; id?: string };
    const ingestOnly = String(((await (await fetch(`${origin}/api/v1/admin/ingestion-keys`, { method: "POST", headers: { cookie, "content-type": "application/json", "x-csrf-token": csrf }, body: JSON.stringify({ name: "ingest-only" }) })).json()) as { key: string }).key);
    const login = (key: string) => fetch(`${origin}/api/v1/auth/key-login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) });
    expect((await login(ingestOnly)).status).toBe(401); expect((await login("sg_notarealkeyatall000000")).status).toBe(401);
    const ok = await login(created.key); expect(ok.status).toBe(200);
    const viewer = (ok.headers.get("set-cookie") ?? "").split(";")[0]!; expect(viewer).toMatch(/^sg_view=/);
    expect(JSON.stringify(await ok.json())).not.toContain(created.key);
    const get = (path: string) => fetch(`${origin}${path}`, { headers: { cookie: viewer } });
    expect((await get("/api/v1/auth/me")).status).toBe(200); expect((await get("/api/v1/summary")).status).toBe(200); expect((await get("/api/v1/usage/breakdown")).status).toBe(200);
    expect((await get("/api/v1/admin/overview")).status).toBe(401); expect((await get("/api/v1/auth/setup-status")).status).toBe(200);
    expect((await fetch(`${origin}/api/v1/admin/ingestion-keys`, { method: "POST", headers: { cookie: viewer, "content-type": "application/json" }, body: JSON.stringify({ name: "x" }) })).status).toBe(401);
    expect((await fetch(`${origin}/api/v1/ingest`, { method: "POST", headers: { cookie: viewer, "content-type": "application/json" }, body: JSON.stringify({ protocol: 1, occurrences: [], meters: [], health: [] }) })).status).toBe(401);
    expect((await fetch(`${origin}/api/v1/summary`, { headers: { cookie: `${viewer}x` } })).status).toBe(401);
    const overview = await (await fetch(`${origin}/api/v1/admin/overview`, { headers: { cookie } })).json() as { ingestionKeys: Array<{ id: string; prefix: string }> };
    const keyId = overview.ingestionKeys.find((item) => created.key.startsWith(item.prefix))!.id;
    expect((await fetch(`${origin}/api/v1/admin/ingestion-keys/${keyId}`, { method: "DELETE", headers: { cookie, "x-csrf-token": csrf } })).status).toBeLessThan(300);
    expect((await get("/api/v1/summary")).status).toBe(401);
    const audit = new Store(join(directory, "test.sqlite")); const events = audit.database.prepare("SELECT event, details_json details FROM audit_log WHERE event LIKE 'auth.key_login%'").all() as Array<{ event: string; details: string }>; audit.database.close();
    expect(events.some((row) => row.event === "auth.key_login")).toBe(true); expect(events.some((row) => row.event === "auth.key_login_failed")).toBe(true); expect(JSON.stringify(events)).not.toContain(created.key);
  });
  it("enforces CSRF and supports one-time-visible named ingestion keys", async () => {
    const rejected = await fetch(`${origin}/api/v1/admin/ingestion-keys`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ name: "test" }) });
    expect(rejected.status).toBe(403);
    const created = await fetch(`${origin}/api/v1/admin/ingestion-keys`, { method: "POST", headers: { cookie, "content-type": "application/json", "x-csrf-token": csrf }, body: JSON.stringify({ name: "test" }) });
    expect(created.status).toBe(201); const key = String((await created.json() as { key: string }).key); expect(key).toMatch(/^sg_/);
    const accepted = await fetch(`${origin}/api/v1/ingest`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ protocol: 1, occurrences: [], meters: [], health: [] }) });
    expect(accepted.status).toBe(202);
  });
});

function availablePort(): Promise<number> { return new Promise((resolve, reject) => { const server = createServer(); server.once("error", reject); server.listen(0, "127.0.0.1", () => { const address = server.address(); if (!address || typeof address === "string") return reject(new Error("No test port")); server.close(() => resolve(address.port)); }); }); }
