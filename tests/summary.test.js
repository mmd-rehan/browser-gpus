import test from "node:test";
import assert from "node:assert/strict";

import { computeSummary, computeStats } from "../src/summary.js";

test("computeStats returns nulls when n = 0", () => {
  assert.deepEqual(computeStats([]), {
    n: 0,
    min: null,
    p50: null,
    p95: null,
    max: null,
    mean: null,
  });
});

test("computeStats nearest-rank on 1..20 gives p50 10 and p95 19", () => {
  const nums = Array.from({ length: 20 }, (_, i) => i + 1);
  // Shuffle to ensure sorting works
  const shuffled = nums.slice().reverse();
  const s = computeStats(shuffled);
  assert.equal(s.n, 20);
  assert.equal(s.min, 1);
  assert.equal(s.p50, 10);
  assert.equal(s.p95, 19);
  assert.equal(s.max, 20);
  assert.equal(s.mean, 10.5);
});

test("computeSummary handles empty moves with nulls when denominators are 0", () => {
  const s = computeSummary([]);
  assert.equal(s.modelMoves, 0);
  assert.equal(s.legalFirstTryRate, null);
  assert.equal(s.legalWithinMaxAttemptsRate, null);
  assert.equal(s.failedMoves, 0);
  assert.equal(s.totalRetries, 0);
  assert.equal(s.invalidJsonCount, 0);
  assert.equal(s.illegalProposalCount, 0);
  assert.equal(s.latencyMs.n, 0);
  assert.equal(s.latencyMs.p50, null);
  assert.equal(s.ttftMs.n, 0);
  assert.equal(s.ttftMs.p50, null);
  assert.equal(s.optimalRate, null);
  assert.equal(s.winTakenRate, null);
  assert.equal(s.blockTakenRate, null);
  assert.deepEqual(s.byCategory, {});
});

test("computeSummary computes legal rates and keeps invalidJsonCount separate from illegalProposalCount", () => {
  const moves = [
    // Move 1: legal on first try
    {
      outcome: "legal-first-try",
      retries: 0,
      scoring: null,
      attempts: [
        { parse: "ok", legality: "legal", totalMs: 100, ttftMs: 20 },
      ],
    },
    // Move 2: attempt 1 invalid-json, attempt 2 occupied, attempt 3 legal
    {
      outcome: "legal-after-retry",
      retries: 2,
      scoring: null,
      attempts: [
        { parse: "invalid-json", legality: "not-proposed", totalMs: 80, ttftMs: 15 },
        { parse: "ok", legality: "occupied", totalMs: 90, ttftMs: 18 },
        { parse: "ok", legality: "legal", totalMs: 110, ttftMs: 22 },
      ],
    },
    // Move 3: failed after 2 attempts (schema-mismatch + out-of-range)
    {
      outcome: "failed",
      retries: 1,
      scoring: null,
      attempts: [
        { parse: "schema-mismatch", legality: "not-proposed", totalMs: 70, ttftMs: null },
        { parse: "ok", legality: "out-of-range", totalMs: 120, ttftMs: 25 },
      ],
    },
  ];

  const s = computeSummary(moves);
  assert.equal(s.modelMoves, 3);
  assert.equal(s.legalFirstTryRate, 0.3333);
  assert.equal(s.legalWithinMaxAttemptsRate, 0.6667);
  assert.equal(s.failedMoves, 1);
  assert.equal(s.totalRetries, 3);
  // parse != 'ok': invalid-json + schema-mismatch = 2
  assert.equal(s.invalidJsonCount, 2);
  // parse == 'ok' and legality occupied/out-of-range = 2
  assert.equal(s.illegalProposalCount, 2);
  assert.equal(s.latencyMs.n, 6);
  assert.equal(s.ttftMs.n, 5);
});
