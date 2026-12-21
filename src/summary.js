/**
 * Pure summary statistics for run logs (schema/run-log.v1.schema.json `summary` block).
 * Percentiles use the nearest-rank method. Rates are rounded to 4 decimals, ms to 0.1.
 */

/**
 * Rounds a rate (0..1) to 4 decimal places.
 * @param {number} num
 * @param {number} den
 * @returns {number | null}
 */
function computeRate(num, den) {
  if (den <= 0) {
    return null;
  }
  return Math.round((num / den) * 10000) / 10000;
}

/**
 * Rounds a millisecond measurement to 0.1 ms.
 * @param {number} n
 * @returns {number}
 */
function round1(n) {
  return Math.round(n * 10) / 10;
}

/**
 * Computes nearest-rank percentile on a non-empty sorted ascending array.
 * @param {number[]} sorted
 * @param {number} p in (0, 1]
 * @returns {number}
 */
function nearestRank(sorted, p) {
  const rank = Math.ceil(p * sorted.length);
  const idx = Math.max(0, Math.min(sorted.length - 1, rank - 1));
  return sorted[idx];
}

/**
 * Computes the `$defs/stats` summary object for a numeric sample list.
 * @param {number[]} values
 * @returns {{
 *   n: number,
 *   min: number | null,
 *   p50: number | null,
 *   p95: number | null,
 *   max: number | null,
 *   mean: number | null
 * }}
 */
export function computeStats(values) {
  if (!Array.isArray(values) || values.length === 0) {
    return {
      n: 0,
      min: null,
      p50: null,
      p95: null,
      max: null,
      mean: null,
    };
  }

  const sorted = values.slice().sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);

  return {
    n,
    min: round1(sorted[0]),
    p50: round1(nearestRank(sorted, 0.5)),
    p95: round1(nearestRank(sorted, 0.95)),
    max: round1(sorted[n - 1]),
    mean: round1(sum / n),
  };
}

/**
 * Computes the full `summary` block from an array of move records.
 *
 * @param {Array<any>} moves
 * @param {{ positionsById?: Map<string, { category: string }> | Record<string, { category: string }> }} [options]
 */
export function computeSummary(moves, options = {}) {
  const list = Array.isArray(moves) ? moves : [];
  const modelMoves = list.length;

  let legalFirstTry = 0;
  let legalWithinMax = 0;
  let failedMoves = 0;
  let totalRetries = 0;
  let invalidJsonCount = 0;
  let illegalProposalCount = 0;

  /** @type {number[]} */
  const latencies = [];
  /** @type {number[]} */
  const ttfts = [];

  let scoredCount = 0;
  let optimalCount = 0;
  let winDen = 0;
  let winNum = 0;
  let blockDen = 0;
  let blockNum = 0;

  /** @type {Map<string, { n: number, legalFirstTry: number, optimal: number, scored: number }>} */
  const categories = new Map();

  const posLookup = options.positionsById;
  /**
   * @param {string | null | undefined} positionId
   * @returns {string | null}
   */
  function getCategory(positionId) {
    if (!positionId || !posLookup) return null;
    const pos = posLookup instanceof Map ? posLookup.get(positionId) : posLookup[positionId];
    return pos && typeof pos.category === "string" ? pos.category : null;
  }

  for (const move of list) {
    if (move.outcome === "legal-first-try") {
      legalFirstTry += 1;
      legalWithinMax += 1;
    } else if (move.outcome === "legal-after-retry") {
      legalWithinMax += 1;
    } else if (move.outcome === "failed") {
      failedMoves += 1;
    }

    totalRetries += typeof move.retries === "number" ? move.retries : 0;

    for (const att of move.attempts || []) {
      if (att.parse !== "ok") {
        invalidJsonCount += 1;
      } else if (att.legality === "occupied" || att.legality === "out-of-range") {
        illegalProposalCount += 1;
      }

      if (typeof att.totalMs === "number" && Number.isFinite(att.totalMs)) {
        latencies.push(att.totalMs);
      }
      if (typeof att.ttftMs === "number" && Number.isFinite(att.ttftMs)) {
        ttfts.push(att.ttftMs);
      }
    }

    if (move.scoring) {
      scoredCount += 1;
      if (move.scoring.isOptimal) {
        optimalCount += 1;
      }
      if (move.scoring.hadWinningMove) {
        winDen += 1;
        if (move.scoring.playedWinningMove) {
          winNum += 1;
        }
      }
      if (move.scoring.hadBlockingMove && !move.scoring.hadWinningMove) {
        blockDen += 1;
        if (move.scoring.playedBlockingMove) {
          blockNum += 1;
        }
      }
    }

    const cat = getCategory(move.positionId);
    if (cat) {
      let bucket = categories.get(cat);
      if (!bucket) {
        bucket = { n: 0, legalFirstTry: 0, optimal: 0, scored: 0 };
        categories.set(cat, bucket);
      }
      bucket.n += 1;
      if (move.outcome === "legal-first-try") {
        bucket.legalFirstTry += 1;
      }
      if (move.scoring) {
        bucket.scored += 1;
        if (move.scoring.isOptimal) {
          bucket.optimal += 1;
        }
      }
    }
  }

  /** @type {Record<string, { n: number, legalFirstTryRate: number | null, optimalRate: number | null }>} */
  const byCategory = {};
  for (const [cat, bucket] of categories.entries()) {
    byCategory[cat] = {
      n: bucket.n,
      legalFirstTryRate: computeRate(bucket.legalFirstTry, bucket.n),
      optimalRate: computeRate(bucket.optimal, bucket.scored),
    };
  }

  return {
    modelMoves,
    legalFirstTryRate: computeRate(legalFirstTry, modelMoves),
    legalWithinMaxAttemptsRate: computeRate(legalWithinMax, modelMoves),
    failedMoves,
    totalRetries,
    invalidJsonCount,
    illegalProposalCount,
    latencyMs: computeStats(latencies),
    ttftMs: computeStats(ttfts),
    optimalRate: computeRate(optimalCount, scoredCount),
    winTakenRate: computeRate(winNum, winDen),
    blockTakenRate: computeRate(blockNum, blockDen),
    byCategory,
  };
}
