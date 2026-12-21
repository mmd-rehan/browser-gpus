/**
 * Run log builder and browser JSON exporter (docs/METHODOLOGY.md §8).
 * Pure except for downloadJson(), which touches document/URL only when called in a browser.
 */

import { APP_VERSION } from "./version.js";
import { PROMPT_VERSION } from "./prompt.js";
import { computeSummary } from "./summary.js";

/**
 * Creates a new run log matching schema/run-log.v1.schema.json.
 * @param {{
 *   runType: "game" | "benchmark",
 *   promptSha256: string,
 *   positionSetVersion?: string | null,
 *   environment: object,
 *   backend: object,
 *   settings: object,
 *   notes?: string | null
 * }} params
 */
export function createRunLog({
  runType,
  promptSha256,
  positionSetVersion = null,
  environment,
  backend,
  settings,
  notes = null,
}) {
  const now = new Date().toISOString();
  return {
    schemaVersion: "ttt-runlog/1.0.0",
    runId: globalThis.crypto.randomUUID(),
    runType,
    startedAt: now,
    endedAt: now,
    app: {
      name: "ttt-builtin-ai-bench",
      version: APP_VERSION,
      promptVersion: PROMPT_VERSION,
      promptSha256,
      positionSetVersion,
    },
    environment,
    backend,
    settings,
    moves: [],
    games: [],
    summary: computeSummary([]),
    notes,
  };
}

/**
 * Appends a move record to the run log.
 * @param {any} log
 * @param {object} moveRecord
 */
export function addMove(log, moveRecord) {
  log.moves.push(moveRecord);
}

/**
 * Appends a completed game summary to the run log.
 * @param {any} log
 * @param {{ gameId: string, humanMark: "X" | "O", modelMark: "X" | "O", result: "human-win" | "model-win" | "draw" | "abandoned", moveCount: number }} gameRecord
 */
export function addGame(log, gameRecord) {
  log.games.push(gameRecord);
}

/**
 * Finalizes the run log by setting endedAt and computing the summary block.
 * @param {any} log
 * @param {{ positionsById?: Map<string, { category: string }> | Record<string, { category: string }>, notes?: string | null, userReportedModelVersion?: string | null }} [options]
 */
export function finalize(log, options = {}) {
  log.endedAt = new Date().toISOString();
  if (Object.prototype.hasOwnProperty.call(options, "notes")) {
    const trimmed = typeof options.notes === "string" ? options.notes.trim() : "";
    log.notes = trimmed.length > 0 ? trimmed : null;
  }
  if (
    Object.prototype.hasOwnProperty.call(options, "userReportedModelVersion") &&
    log.backend?.modelVersion
  ) {
    const trimmed =
      typeof options.userReportedModelVersion === "string"
        ? options.userReportedModelVersion.trim()
        : "";
    log.backend.modelVersion.userReported = trimmed.length > 0 ? trimmed : null;
  }
  log.summary = computeSummary(log.moves, { positionsById: options.positionsById });
  return log;
}

/**
 * Formats the export file name:
 * ttt-<runType>-<cohort>-<browser major>-<YYYYMMDD-HHmmss>.json
 * with unsafe characters replaced by '-'.
 * @param {any} log
 * @returns {string}
 */
export function buildExportFilename(log) {
  const safe = (val) =>
    String(val ?? "unknown")
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "unknown";

  const d = new Date(log.endedAt || log.startedAt || Date.now());
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;

  const runType = safe(log.runType);
  const cohort = safe(log.backend?.cohort);
  const browserMajor = safe(log.environment?.browser?.majorVersion ?? "unknown");
  return `ttt-${runType}-${cohort}-${browserMajor}-${stamp}.json`;
}

/**
 * Browser-only helper that downloads a finalized run log as pretty-printed JSON.
 * @param {any} log
 */
export function downloadJson(log) {
  const filename = buildExportFilename(log);
  const blob = new Blob([JSON.stringify(log, null, 2) + "\n"], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return filename;
}
