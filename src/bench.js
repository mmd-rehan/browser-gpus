/**
 * Benchmark runner.
 * Runs fixed positions in file order, `repeats` times each, through askModelForMove
 * with mode "benchmark" and a fresh session per move.
 */

import { buildMovePrompt, RESPONSE_SCHEMA, promptSha256 } from "./prompt.js";
import { askModelForMove } from "./engine.js";
import { detectEnvironment } from "./env.js";
import { createRunLog, addMove, finalize } from "./runlog.js";
import { scoreMove } from "./scoring.js";

/**
 * Checks whether an error or signal represents an abort.
 * @param {unknown} err
 * @param {AbortSignal | undefined} signal
 * @returns {boolean}
 */
function isAbort(err, signal) {
  if (signal?.aborted) return true;
  return Boolean(err && typeof err === "object" && "name" in err && err.name === "AbortError");
}

/**
 * Runs a benchmark over the provided positions file object and returns a finalized run log.
 *
 * @param {{
 *   backend: any,
 *   positions: { setId: string, setVersion: string, positions: Array<any> },
 *   repeats?: number,
 *   maxAttempts?: number,
 *   warmupPrompts?: number,
 *   signal?: AbortSignal,
 *   onProgress?: (info: { phase: "warmup" | "running" | "done" | "stopped", completed: number, total: number, position?: any, repeat?: number, record?: any }) => void,
 *   environment?: any,
 *   userReportedModelVersion?: string | null,
 *   notes?: string | null
 * }} params
 */
export async function runBenchmark({
  backend,
  positions,
  repeats = 3,
  maxAttempts = 3,
  warmupPrompts = 1,
  signal,
  onProgress,
  environment,
  userReportedModelVersion = null,
  notes = null,
}) {
  const posList = positions.positions;
  const total = posList.length * repeats;
  const positionsById = new Map(posList.map((p) => [p.id, p]));

  const env = environment ?? (await detectEnvironment());
  const sha = await promptSha256();
  const backendDesc = backend.describe();
  if (userReportedModelVersion && backendDesc.modelVersion) {
    const trimmed = userReportedModelVersion.trim();
    backendDesc.modelVersion.userReported = trimmed.length > 0 ? trimmed : null;
  }

  const log = createRunLog({
    runType: "benchmark",
    promptSha256: sha,
    positionSetVersion: positions.setVersion,
    environment: env,
    backend: backendDesc,
    settings: {
      maxAttempts,
      repeats,
      sessionStrategy: "fresh-clone-per-move",
      streaming: true,
      modelMarkInGames: null,
      warmupPrompts,
    },
    notes,
  });

  let stoppedByUser = false;

  // Untimed, unrecorded warm-up prompts
  for (let w = 0; w < warmupPrompts; w += 1) {
    if (signal?.aborted) {
      stoppedByUser = true;
      break;
    }
    if (typeof onProgress === "function") {
      onProgress({ phase: "warmup", completed: 0, total });
    }
    const samplePos = posList[0];
    let session = null;
    try {
      session = await backend.openMoveSession();
      await session.ask(buildMovePrompt(samplePos.board, samplePos.toMove), {
        schema: RESPONSE_SCHEMA,
        signal,
      });
    } catch (err) {
      if (isAbort(err, signal)) {
        stoppedByUser = true;
        break;
      }
      // Non-abort warm-up error does not record a move; proceed to benchmark.
    } finally {
      if (session && typeof session.close === "function") {
        try {
          await session.close();
        } catch {
          // Ignore close errors.
        }
      }
    }
  }

  let seq = 0;
  if (!stoppedByUser) {
    outer: for (const pos of posList) {
      for (let repeat = 1; repeat <= repeats; repeat += 1) {
        if (signal?.aborted) {
          stoppedByUser = true;
          break outer;
        }
        try {
          const { record } = await askModelForMove({
            backend,
            board: pos.board,
            modelMark: pos.toMove,
            maxAttempts,
            mode: "benchmark",
            meta: {
              seq,
              gameId: null,
              positionId: pos.id,
              repeat,
            },
            signal,
          });
          record.scoring = scoreMove(pos, record);
          addMove(log, record);
          seq += 1;

          if (typeof onProgress === "function") {
            onProgress({
              phase: "running",
              completed: log.moves.length,
              total,
              position: pos,
              repeat,
              record,
            });
          }
        } catch (err) {
          if (isAbort(err, signal)) {
            stoppedByUser = true;
            break outer;
          }
          throw err;
        }
      }
    }
  }

  const finalNotes = stoppedByUser
    ? `stopped by user after ${log.moves.length} of ${total} moves`
    : notes;

  finalize(log, {
    positionsById,
    notes: finalNotes,
    userReportedModelVersion,
  });

  if (typeof onProgress === "function") {
    onProgress({
      phase: stoppedByUser ? "stopped" : "done",
      completed: log.moves.length,
      total,
    });
  }

  return log;
}
