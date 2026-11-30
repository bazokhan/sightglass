import { describe, expect, it } from "vitest";
import { axisSize, rankingLink, restartIndexes } from "../apps/dashboard/src/layout.js";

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
