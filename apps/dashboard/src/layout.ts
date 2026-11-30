/** Pixel width for a y axis that must fit its widest label (10px monospace is about 6.2px per glyph) plus tick and padding. */
export function axisSize(labels: string[]): number {
  const longest = labels.reduce((max, label) => Math.max(max, label.length), 0);
  return Math.max(40, Math.ceil(longest * 6.2) + 16);
}

/** Where the first column of a ranking row (Database, Dependencies) links: the operation page of its source operation. */
export function rankingLink(row: Record<string, unknown>): string | undefined {
  return typeof row.sourceOperation === "string" && row.sourceOperation ? `/operation/${encodeURIComponent(row.sourceOperation)}` : undefined;
}

/** Indexes of health samples where the server detected a process restart. */
export function restartIndexes(samples: Array<{ restartDetected?: number }>): number[] {
  const found: number[] = [];
  samples.forEach((sample, index) => { if (sample.restartDetected) found.push(index); });
  return found;
}

/** Human duration; callers keep the original milliseconds in a title. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms)) return "—";
  const sign = ms < 0 ? "-" : "";
  const value = Math.abs(ms);
  if (value < 1000) return `${sign}${Number(value.toFixed(2))} ms`;
  if (value < 60000) return `${sign}${Number((value / 1000).toFixed(2))} s`;
  const seconds = Math.floor(value / 1000);
  if (seconds < 3600) return `${sign}${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${sign}${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m ${seconds % 60}s`;
}

export function pageRows<T extends Record<string, unknown>>(rows: T[], query: string, page: number, size: number) {
  const needle = query.trim().toLocaleLowerCase();
  const filtered = needle ? rows.filter(row => Object.values(row).some(value => String(value ?? "").toLocaleLowerCase().includes(needle))) : rows;
  const pages = Math.max(1, Math.ceil(filtered.length / size));
  const current = Math.max(0, Math.min(page, pages - 1));
  return { rows: filtered.slice(current * size, (current + 1) * size), total: filtered.length, pages, page: current };
}
