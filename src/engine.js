/**
 * Shared attempt/retry engine for asking a model backend for a move (docs/METHODOLOGY.md §5).
 * Pure of window/document so Node tests can run it offline.
 */

import { legalMoves } from "./game.js";
import {
  RESPONSE_SCHEMA,
  buildMovePrompt,
  buildRetryMessage,
  parseModelReply,
  checkLegality,
} from "./prompt.js";

/**
 * Rounds a millisecond measurement to 0.1 ms precision.
 * @param {number} n
 * @returns {number}
 */
function round1(n) {
  return Math.round(n * 10) / 10;
}

/**
 * Checks whether an error or signal represents an abort.
 * @param {unknown} err
 * @param {AbortSignal | undefined} signal
 * @returns {boolean}
 */
function isAbort(err, signal) {
  if (signal?.aborted) {
    return true;
  }
  return Boolean(err && typeof err === "object" && "name" in err && err.name === "AbortError");
}

/**
 * Creates a standard AbortError.
 * @param {AbortSignal | undefined} signal
 * @returns {Error}
 */
function toAbortError(signal) {
  if (signal?.reason instanceof Error && signal.reason.name === "AbortError") {
    return signal.reason;
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

/**
 * Safely closes a move session, ignoring errors during teardown.
 * @param {{ close?: () => Promise<void> } | null} session
 */
async function safeClose(session) {
  if (session && typeof session.close === "function") {
    try {
      await session.close();
    } catch {
      // Ignore close errors during cleanup.
    }
  }
}

/**
 * Asks a backend for a move with retries, validation, and strict run-log recording.
 *
 * @param {{
 *   backend: {
 *     openMoveSession: () => Promise<{
 *       ask: (text: string, opts?: { schema?: object, signal?: AbortSignal, onChunk?: (chunk: string) => void }) => Promise<{ text: string, ttftMs: number | null, totalMs: number }>,
 *       contextUsage?: () => number | null,
 *       close: () => Promise<void>
 *     }>
 *   },
 *   board: string,
 *   modelMark: "X" | "O",
 *   maxAttempts?: number,
 *   mode?: "game" | "benchmark",
 *   meta?: { seq?: number, gameId?: string | null, positionId?: string | null, repeat?: number | null },
 *   signal?: AbortSignal,
 *   onUpdate?: (update: { attempt: number, maxAttempts: number, phase: string, attempts: object[] }) => void,
 *   random?: () => number
 * }} params
 * @returns {Promise<{ record: object, cellToPlay: number | null }>}
 */
export async function askModelForMove({
  backend,
  board,
  modelMark,
  maxAttempts = 3,
  mode = "game",
  meta = {},
  signal,
  onUpdate,
  random = Math.random,
}) {
  if (signal?.aborted) {
    throw toAbortError(signal);
  }

  const movePrompt = buildMovePrompt(board, modelMark);
  let session = await backend.openMoveSession();

  if (signal?.aborted) {
    await safeClose(session);
    throw toAbortError(signal);
  }

  /** @type {object[]} */
  const attempts = [];
  /** @type {number | null} */
  let finalCell = null;
  /** @type {"legal-first-try" | "legal-after-retry" | "failed"} */
  let outcome = "failed";
  /** @type {string | null} */
  let acceptedExplanation = null;
  /** @type {string} */
  let nextPrompt = movePrompt;
  /** @type {number | null} */
  let contextUsageAfter = null;

  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (signal?.aborted) {
        throw toAbortError(signal);
      }

      if (typeof onUpdate === "function") {
        onUpdate({ attempt, maxAttempts, phase: "attempt-start", attempts: attempts.slice() });
      }

      const startedAt = new Date().toISOString();
      const t0 = performance.now();

      /** @type {{ text: string, ttftMs: number | null, totalMs: number }} */
      let response;
      try {
        response = await session.ask(nextPrompt, {
          schema: RESPONSE_SCHEMA,
          signal,
        });
      } catch (err) {
        if (isAbort(err, signal)) {
          throw toAbortError(signal);
        }

        const totalMs = round1(performance.now() - t0);
        const errName =
          err && typeof err === "object" && "name" in err && err.name
            ? String(err.name)
            : "Error";
        const errMessage =
          err && typeof err === "object" && "message" in err && err.message
            ? String(err.message)
            : String(err);

        attempts.push({
          attempt,
          startedAt,
          ttftMs: null,
          totalMs,
          rawOutput: "",
          outputChars: 0,
          parse: "error",
          proposedCell: null,
          legality: "not-proposed",
          error: { name: errName, message: errMessage },
        });

        if (typeof onUpdate === "function") {
          onUpdate({ attempt, maxAttempts, phase: "attempt-end", attempts: attempts.slice() });
        }

        if (attempt < maxAttempts) {
          await safeClose(session);
          session = await backend.openMoveSession();
          nextPrompt = movePrompt;
        }
        continue;
      }

      if (signal?.aborted) {
        throw toAbortError(signal);
      }

      const rawText = typeof response.text === "string" ? response.text : "";
      const ttftMs =
        response.ttftMs === null || response.ttftMs === undefined
          ? null
          : round1(response.ttftMs);
      const totalMs = round1(
        typeof response.totalMs === "number"
          ? response.totalMs
          : performance.now() - t0
      );

      const parsed = parseModelReply(rawText);
      const legality =
        parsed.parse === "ok"
          ? checkLegality(board, parsed.proposedCell)
          : "not-proposed";

      attempts.push({
        attempt,
        startedAt,
        ttftMs,
        totalMs,
        rawOutput: rawText.slice(0, 2000),
        outputChars: rawText.length,
        parse: parsed.parse,
        proposedCell: parsed.proposedCell,
        legality,
        error: null,
      });

      if (typeof onUpdate === "function") {
        onUpdate({ attempt, maxAttempts, phase: "attempt-end", attempts: attempts.slice() });
      }

      if (parsed.parse === "ok" && legality === "legal") {
        finalCell = /** @type {number} */ (parsed.proposedCell) - 1;
        outcome = attempt === 1 ? "legal-first-try" : "legal-after-retry";
        acceptedExplanation = parsed.explanation;
        break;
      }

      if (attempt < maxAttempts) {
        if (parsed.parse === "ok") {
          nextPrompt = buildRetryMessage(
            /** @type {"occupied" | "out-of-range"} */ (legality),
            board,
            parsed.proposedCell
          );
        } else {
          nextPrompt = buildRetryMessage(parsed.parse, board, null);
        }
      }
    }

    if (session && typeof session.contextUsage === "function") {
      const usage = session.contextUsage();
      contextUsageAfter = typeof usage === "number" ? usage : null;
    }
  } finally {
    await safeClose(session);
  }

  let fallbackApplied = false;
  /** @type {number | null} */
  let cellToPlay = finalCell;

  if (finalCell === null && mode === "game") {
    const legal = legalMoves(board);
    if (legal.length > 0) {
      const idx = Math.min(legal.length - 1, Math.floor(random() * legal.length));
      cellToPlay = legal[idx];
      fallbackApplied = true;
    }
  }

  const record = {
    seq: meta.seq ?? 0,
    gameId: meta.gameId ?? null,
    positionId: meta.positionId ?? null,
    repeat: meta.repeat ?? null,
    boardBefore: board,
    modelMark,
    attempts,
    finalCell,
    outcome,
    fallbackApplied,
    retries: attempts.length - 1,
    explanation: finalCell !== null ? acceptedExplanation : null,
    scoring: null,
    device: {
      pressureSamples: [],
      longTasks: null,
    },
    contextUsageAfter,
  };

  return { record, cellToPlay };
}
