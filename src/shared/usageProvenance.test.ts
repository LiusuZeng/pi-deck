import { describe, expect, it } from "vitest";
import { reportedCacheUsageFromRecord } from "./usageProvenance.js";

describe("reportedCacheUsageFromRecord", () => {
  it("keeps Pi generic all-zero cache placeholders unavailable", () => {
    expect(
      reportedCacheUsageFromRecord({ cacheRead: 0, cacheWrite: 0 }),
    ).toEqual({});
  });

  it("preserves generic positive aggregates and their zero counterpart", () => {
    expect(
      reportedCacheUsageFromRecord({ cacheRead: 12, cacheWrite: 0 }),
    ).toEqual({ cacheReadTokens: 12, cacheWriteTokens: 0 });
  });

  it("preserves explicitly named cache counters, including zeroes", () => {
    expect(
      reportedCacheUsageFromRecord({
        cacheRead: 0,
        cacheWrite: 0,
        cacheReadTokens: 0,
        cache_write_tokens: 0,
      }),
    ).toEqual({ cacheReadTokens: 0, cacheWriteTokens: 0 });
  });
});
