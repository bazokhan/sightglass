import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

function positiveInteger(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
  return value;
}

export const KEY_SCOPES = ["ingest", "read"] as const;
export type KeyScope = (typeof KEY_SCOPES)[number];

export function parseScopes(value: string | undefined, fallback: KeyScope[]): KeyScope[] {
  if (!value || !value.trim()) return fallback;
  const scopes = value.split(/[+,\s]+/).filter(Boolean);
  const invalid = scopes.filter((scope) => !(KEY_SCOPES as readonly string[]).includes(scope));
  if (invalid.length) throw new Error(`Unknown API key scope: ${invalid.join(", ")}`);
  return [...new Set(scopes)] as KeyScope[];
}

// SIGHTGLASS_KEY_SCOPES="sg_abcdefgh:ingest+read;sg_12345678:ingest" overrides the stored scopes of keys by their public prefix.
function parseOverrides(value: string | undefined): Record<string, KeyScope[]> {
  const result: Record<string, KeyScope[]> = {};
  for (const entry of (value ?? "").split(";").map((item) => item.trim()).filter(Boolean)) {
    const split = entry.indexOf(":");
    if (split < 1) throw new Error("SIGHTGLASS_KEY_SCOPES entries look like <key prefix>:<scope>+<scope>");
    result[entry.slice(0, split)] = parseScopes(entry.slice(split + 1), []);
  }
  return result;
}

export const config = Object.freeze({
  port: positiveInteger("SIGHTGLASS_PORT", 7777),
  databasePath: process.env.SIGHTGLASS_DATABASE_PATH
    ? resolve(process.env.SIGHTGLASS_DATABASE_PATH)
    : fileURLToPath(new URL("../../../data/sightglass.db", import.meta.url)),
  dashboardPath: process.env.SIGHTGLASS_DASHBOARD_PATH
    ? resolve(process.env.SIGHTGLASS_DASHBOARD_PATH)
    : fileURLToPath(new URL("../../dashboard/dist", import.meta.url)),
  apiKey: process.env.SIGHTGLASS_API_KEY,
  apiKeyScopes: parseScopes(process.env.SIGHTGLASS_API_KEY_SCOPES, ["ingest"]),
  keyScopeOverrides: parseOverrides(process.env.SIGHTGLASS_KEY_SCOPES),
  publicUrl: process.env.SIGHTGLASS_PUBLIC_URL,
  installationSecret: process.env.SIGHTGLASS_SECRET,
  trustProxy: process.env.SIGHTGLASS_TRUST_PROXY === "true",
  secureCookies: process.env.NODE_ENV === "production" && process.env.SIGHTGLASS_INSECURE_HTTP !== "true",
  updateChecks: process.env.SIGHTGLASS_UPDATE_CHECKS !== "false",
  version: process.env.SIGHTGLASS_VERSION ?? "0.1.0",
  successRetentionDays: positiveInteger("SIGHTGLASS_SUCCESS_RETENTION_DAYS", 7),
  errorRetentionDays: positiveInteger("SIGHTGLASS_ERROR_RETENTION_DAYS", 30),
  aggregateRetentionDays: positiveInteger("SIGHTGLASS_AGGREGATE_RETENTION_DAYS", 365),
});
