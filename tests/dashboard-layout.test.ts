import { describe, expect, it } from "vitest";
import { axisSize, rankingLink, restartIndexes, formatDuration, pageRows } from "../apps/dashboard/src/layout.js";

describe("dashboard layout helpers", () => {
  it("sizes the y axis to its widest label so ticks such as 250 MB are not clipped", () => {
    expect(axisSize([])).toBe(40);
    expect(axisSize(["0", "5"])).toBe(40);
    expect(axisSize(["50 MB", "250 MB"])).toBeGreaterThanOrEqual(6 * 6 + 16);
    expect(axisSize(["250 MB"])).toBeGreaterThan(axisSize(["25"]));
  });
  it("finds the health samples where a restart was detected", () => {
    expect(restartIndexes([{ restartDetected: 0 }, { restartDetected: 1 }, {}, { restartDetected: 1 }])).toEqual([1, 3]);
    expect(restartIndexes([])).toEqual([]);
  });
  it("links Database and Dependencies ranking rows to their source operation", () => {
    expect(rankingLink({ sourceOperation: "image.generate", operation: "User.findMany" })).toBe("/operation/image.generate");
    expect(rankingLink({ sourceOperation: "http.get /a b" })).toBe("/operation/http.get%20%2Fa%20b");
    expect(rankingLink({ operation: "x" })).toBeUndefined();
    expect(rankingLink({ sourceOperation: "" })).toBeUndefined();
  });
});


describe("final walkthrough helpers", () => {
 it("formats milliseconds, seconds and long durations without hiding raw precision in storage", () => {
  expect(formatDuration(999)).toBe("999 ms");
  expect(formatDuration(1000)).toBe("1 s");
  expect(formatDuration(13255.84)).toBe("13.26 s");
  expect(formatDuration(155605)).toBe("2m 35s");
  expect(formatDuration(3600000)).toBe("1h 0m 0s");
  expect(formatDuration(NaN)).toBe("—");
 });
 it("searches all rows before paginating and clamps stale pages", () => {
  const rows = Array.from({length: 1046}, (_, i) => ({ name: `operation-${i}`, service: i === 999 ? "Special" : "common" }));
  expect(pageRows(rows, "", 0, 25).rows).toHaveLength(25);
  expect(pageRows(rows, "", 99, 25).page).toBe(41);
  expect(pageRows(rows, "special", 40, 25)).toMatchObject({total: 1, page: 0, pages: 1});
  expect(pageRows(rows, "missing", 0, 25).rows).toEqual([]);
 });
});
