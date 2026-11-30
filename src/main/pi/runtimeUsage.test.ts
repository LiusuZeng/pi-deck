import assert from "node:assert/strict";
import { it as test } from "vitest";
import {
  runtimeTotalTokensFromSessionStats,
  runtimeUsageFromSessionStats,
  runtimeUsageFromSources,
  runtimeUsageFromState,
} from "./runtimeUsage.js";

test("maps the current Pi get_session_stats aggregate with field provenance", () => {
  // Shape verified from bundled Pi 0.85 source. Values are sanitized and are
  // not represented as a captured authenticated-provider payload.
  const usage = runtimeUsageFromSessionStats({
    tokens: {
      input: 120,
      output: 30,
      cacheRead: 5,
      cacheWrite: 2,
      total: 157,
    },
    cost: 0.0123,
    contextUsage: { tokens: 127, contextWindow: 200000, percent: 0.06 },
  });

  assert.deepEqual(usage, {
    inputTokens: 120,
    outputTokens: 30,
    cacheReadTokens: 5,
    cacheWriteTokens: 2,
    totalTokens: 157,
    contextUsedTokens: 127,
    contextWindowTokens: 200000,
    totalCostUsd: 0.0123,
    reportedFields: [
      "inputTokens",
      "outputTokens",
      "cacheReadTokens",
      "cacheWriteTokens",
      "totalTokens",
      "contextUsedTokens",
      "contextWindowTokens",
      "totalCostUsd",
    ],
  });
});

test("treats missing and Pi's eager all-zero aggregate as unavailable", () => {
  assert.equal(runtimeUsageFromSessionStats(undefined), undefined);
  assert.deepEqual(
    runtimeUsageFromSessionStats({ contextUsage: { contextWindow: 200000 } }),
    {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      contextWindowTokens: 200000,
      reportedFields: ["contextWindowTokens"],
    },
  );
  // This exact no-provider shape was observed from an isolated, offline
  // get_session_stats call. Pi initializes these counters before model usage.
  assert.equal(
    runtimeUsageFromSessionStats({
      assistantMessages: 0,
      totalMessages: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
    }),
    undefined,
  );
});

test("marks null context occupancy as authoritative unavailability", () => {
  assert.deepEqual(
    runtimeUsageFromSessionStats({
      tokens: { input: 120, output: 30, total: 150 },
      contextUsage: { tokens: null, contextWindow: 200000 },
    }),
    {
      inputTokens: 120,
      outputTokens: 30,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 150,
      contextWindowTokens: 200000,
      reportedFields: [
        "inputTokens",
        "outputTokens",
        "totalTokens",
        "contextUsedTokens",
        "contextWindowTokens",
      ],
    },
  );
  assert.deepEqual(
    runtimeUsageFromSessionStats({ contextUsage: { tokens: null } }),
    {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      reportedFields: ["contextUsedTokens"],
    },
  );
});

test("keeps partial aggregates sparse for renderer honesty", () => {
  assert.deepEqual(runtimeUsageFromSessionStats({ tokens: { input: 12 } }), {
    inputTokens: 12,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 12,
    reportedFields: ["inputTokens"],
  });
  assert.deepEqual(
    runtimeUsageFromSessionStats({
      tokens: { input: 12, output: 1, cacheRead: 0, cacheWrite: 0 },
      cost: 0,
    })?.reportedFields,
    ["inputTokens", "outputTokens"],
  );
});

test("preserves explicit cache-only zeroes without claiming eager token or cost zeroes", () => {
  for (const stats of [
    { tokens: { cacheReadTokens: 0, cacheWriteTokens: 0 } },
    {
      tokens: { input: 0, output: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      cost: 0,
    },
  ]) {
    assert.deepEqual(runtimeUsageFromSessionStats(stats), {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      reportedFields: ["cacheReadTokens", "cacheWriteTokens"],
    });
  }
  assert.deepEqual(
    runtimeUsageFromSessionStats({ tokens: { cacheReadTokens: 0 } })
      ?.reportedFields,
    ["cacheReadTokens"],
  );
  assert.equal(
    runtimeUsageFromSessionStats({ tokens: { cacheRead: 0, cacheWrite: 0 } }),
    undefined,
  );
});

test("keeps generic zero cache placeholders sparse but preserves explicit cache zeroes", () => {
  assert.deepEqual(
    runtimeUsageFromSessionStats({
      tokens: { input: 12, output: 1, cacheRead: 0, cacheWrite: 0 },
      cost: 0.001,
    }),
    {
      inputTokens: 12,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 13,
      totalCostUsd: 0.001,
      reportedFields: ["inputTokens", "outputTokens", "totalCostUsd"],
    },
  );
  assert.deepEqual(
    runtimeUsageFromSessionStats({
      tokens: {
        input: 12,
        output: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      cost: 0.001,
    }),
    {
      inputTokens: 12,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 13,
      totalCostUsd: 0.001,
      reportedFields: [
        "inputTokens",
        "outputTokens",
        "cacheReadTokens",
        "cacheWriteTokens",
        "totalCostUsd",
      ],
    },
  );
  assert.deepEqual(
    runtimeUsageFromState({
      usage: { input: 12, output: 1, cacheRead: 0, cacheWrite: 0 },
    }),
    {
      inputTokens: 12,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 13,
      reportedFields: ["inputTokens", "outputTokens"],
    },
  );
});

test("uses only explicit Pi token counters for delegated telemetry", () => {
  assert.equal(
    runtimeTotalTokensFromSessionStats({
      contextUsage: { tokens: 500, contextWindow: 200000 },
    }),
    undefined,
  );
  assert.equal(
    runtimeTotalTokensFromSessionStats({ tokens: { input: 0, output: 0 } }),
    0,
  );
  assert.equal(
    runtimeTotalTokensFromSessionStats({ tokens: { input: 100, output: 10 } }),
    110,
  );
});

test("keeps legacy get_state usage fallback compatible and merges partial stats", () => {
  const state = {
    usage: {
      input: 3,
      output: 4,
      cacheRead: 1,
      total: 8,
      cost: { total: 0.004 },
    },
  };
  assert.deepEqual(runtimeUsageFromState(state), {
    inputTokens: 3,
    outputTokens: 4,
    cacheReadTokens: 1,
    cacheWriteTokens: 0,
    totalTokens: 8,
    totalCostUsd: 0.004,
    reportedFields: [
      "inputTokens",
      "outputTokens",
      "cacheReadTokens",
      "totalTokens",
      "totalCostUsd",
    ],
  });
  assert.deepEqual(runtimeUsageFromSources(state, { tokens: { input: 10 } }), {
    inputTokens: 10,
    outputTokens: 4,
    cacheReadTokens: 1,
    cacheWriteTokens: 0,
    totalTokens: 8,
    totalCostUsd: 0.004,
    reportedFields: [
      "inputTokens",
      "outputTokens",
      "cacheReadTokens",
      "totalTokens",
      "totalCostUsd",
    ],
  });

  assert.deepEqual(
    runtimeUsageFromSources(
      { ...state, usage: { ...state.usage, contextUsedTokens: 900 } },
      {
        tokens: { input: 10 },
        contextUsage: { tokens: null },
      },
    ),
    {
      inputTokens: 10,
      outputTokens: 4,
      cacheReadTokens: 1,
      cacheWriteTokens: 0,
      totalTokens: 8,
      totalCostUsd: 0.004,
      reportedFields: [
        "inputTokens",
        "outputTokens",
        "cacheReadTokens",
        "totalTokens",
        "contextUsedTokens",
        "totalCostUsd",
      ],
    },
  );
});
