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
