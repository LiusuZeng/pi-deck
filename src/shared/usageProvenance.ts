export interface ReportedCacheUsage {
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/**
 * Pi's normalized Usage object eagerly assigns zero to its generic cacheRead
 * and cacheWrite fields when a provider omits cache counters. A positive
 * generic counter proves that aggregate; an all-zero pair does not. This app's
 * named token fields carry explicit counter provenance and may be zero.
 */
export function reportedCacheUsageFromRecord(
  record: Record<string, unknown>,
): ReportedCacheUsage {
  const genericRead = readNonnegativeNumber(record, ["cacheRead"]);
  const genericWrite = readNonnegativeNumber(record, ["cacheWrite"]);
  const explicitRead = readNonnegativeNumber(record, [
    "cacheReadTokens",
    "cache_read",
    "cache_read_tokens",
  ]);
  const explicitWrite = readNonnegativeNumber(record, [
    "cacheWriteTokens",
    "cache_write",
    "cache_write_tokens",
  ]);
  const genericAggregateHasEvidence =
    (genericRead !== undefined && genericRead > 0) ||
    (genericWrite !== undefined && genericWrite > 0);

  return {
    ...(explicitRead !== undefined
      ? { cacheReadTokens: explicitRead }
      : genericAggregateHasEvidence && genericRead !== undefined
        ? { cacheReadTokens: genericRead }
        : {}),
    ...(explicitWrite !== undefined
      ? { cacheWriteTokens: explicitWrite }
      : genericAggregateHasEvidence && genericWrite !== undefined
        ? { cacheWriteTokens: genericWrite }
        : {}),
  };
}

function readNonnegativeNumber(
  record: Record<string, unknown>,
  keys: readonly string[],
): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      return value;
    }
  }
  return undefined;
}
