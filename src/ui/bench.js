import { runBenchmark } from "../bench.js";
import { computeSummary } from "../summary.js";
import { downloadJson } from "../runlog.js";

/**
 * Formats a 0..1 rate as a percentage string, or "not available" if null.
 * @param {number | null | undefined} rate
 * @returns {string}
 */
function fmtPct(rate) {
  if (rate === null || rate === undefined) return "not available";
  return `${(rate * 100).toFixed(1)}%`;
}

/**
 * Formats a millisecond number, or "not available" if null.
 * @param {number | null | undefined} ms
 * @returns {string}
 */
function fmtMs(ms) {
  if (ms === null || ms === undefined) return "not available";
  return `${ms.toFixed(1)} ms`;
}

/**
 * Renders the overall + by-category summary table into tbodyEl.
 * @param {HTMLElement} tbodyEl
 * @param {any} log
 * @param {Map<string, any>} positionsById
 */
function renderSummaryTable(tbodyEl, log, positionsById) {
  tbodyEl.innerHTML = "";
  const overall = log.summary;

  /**
   * @param {string} label
   * @param {any} s
   */
  function addRow(label, s) {
    const tr = document.createElement("tr");
    const cells = [
      label,
      String(s.modelMoves),
      fmtPct(s.legalFirstTryRate),
      fmtPct(s.legalWithinMaxAttemptsRate),
      fmtPct(s.optimalRate),
      fmtPct(s.winTakenRate),
      fmtPct(s.blockTakenRate),
      `${fmtMs(s.latencyMs.p50)} / ${fmtMs(s.latencyMs.p95)}`,
      fmtMs(s.ttftMs.p50),
    ];
    for (const text of cells) {
      const td = document.createElement("td");
      td.textContent = text;
      tr.appendChild(td);
    }
    tbodyEl.appendChild(tr);
  }

  addRow("Overall", overall);

  // Preserve category order as seen in positions file
  /** @type {string[]} */
  const categoryOrder = [];
  for (const pos of positionsById.values()) {
    if (!categoryOrder.includes(pos.category)) {
      categoryOrder.push(pos.category);
    }
  }

  for (const cat of categoryOrder) {
    const catMoves = log.moves.filter(
      (m) => positionsById.get(m.positionId)?.category === cat
    );
    if (catMoves.length === 0) continue;
    const catSummary = computeSummary(catMoves, { positionsById });
    addRow(cat, catSummary);
  }
}

/**
 * Initializes the Benchmark tab UI once a backend is ready.
 * @param {{ getBackend: () => any }} deps
 */
export function initBenchmarkUI({ getBackend }) {
  const metaEl = document.getElementById("bench-meta");
  const repeatsInput = /** @type {HTMLInputElement | null} */ (
    document.getElementById("bench-repeats")
  );
  const startBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById("bench-start-btn")
  );
  const stopBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById("bench-stop-btn")
  );
  const progressEl = document.getElementById("bench-progress");
  const resultsWrapEl = document.getElementById("bench-results-wrap");
  const tableBodyEl = document.getElementById("bench-table-body");
  const modelVersionInput = /** @type {HTMLInputElement | null} */ (
    document.getElementById("bench-model-version")
  );
  const notesInput = /** @type {HTMLInputElement | null} */ (
    document.getElementById("bench-notes")
  );
  const downloadBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById("bench-download-btn")
  );
  const errorEl = document.getElementById("bench-error");

  if (!startBtn || !stopBtn || !repeatsInput || !progressEl || !tableBodyEl) {
    return;
  }

  /** @type {any} */
  let positionsFile = null;
  /** @type {Map<string, any>} */
  let positionsById = new Map();
  /** @type {AbortController | null} */
  let activeController = null;
  /** @type {any} */
  let lastLog = null;

  async function ensurePositions() {
    if (positionsFile) return positionsFile;
    const res = await fetch("./bench/positions.v1.json");
    if (!res.ok) {
      throw new Error(`Failed to load bench/positions.v1.json (${res.status})`);
    }
    positionsFile = await res.json();
    positionsById = new Map(positionsFile.positions.map((p) => [p.id, p]));
    if (metaEl) {
      metaEl.textContent = `Position set ${positionsFile.setId} v${positionsFile.setVersion} · ${positionsFile.positions.length} positions · max 3 attempts · 1 warm-up prompt`;
    }
    return positionsFile;
  }

  // Preload metadata quietly
  void ensurePositions().catch((err) => {
    if (metaEl) metaEl.textContent = String(err?.message || err);
  });

  startBtn.addEventListener("click", async () => {
    const backend = getBackend();
    if (!backend) return;

    const rawRepeats = Number.parseInt(repeatsInput.value, 10);
    const repeats = Number.isInteger(rawRepeats)
      ? Math.max(1, Math.min(10, rawRepeats))
      : 3;
    repeatsInput.value = String(repeats);

    if (errorEl) errorEl.hidden = true;
    startBtn.disabled = true;
    repeatsInput.disabled = true;
    stopBtn.hidden = false;
    stopBtn.disabled = false;
    if (resultsWrapEl) resultsWrapEl.hidden = true;
    lastLog = null;

    const controller = new AbortController();
    activeController = controller;

    try {
      const positions = await ensurePositions();
      const total = positions.positions.length * repeats;
      progressEl.textContent = `0 / ${total} (warming up…)`;

      const log = await runBenchmark({
        backend,
        positions,
        repeats,
        maxAttempts: 3,
        warmupPrompts: 1,
        signal: controller.signal,
        userReportedModelVersion: modelVersionInput?.value || null,
        notes: notesInput?.value || null,
        onProgress({ phase, completed, total: tot }) {
          if (phase === "warmup") {
            progressEl.textContent = `0 / ${tot} (warming up…)`;
          } else if (phase === "running") {
            progressEl.textContent = `${completed} / ${tot}`;
          } else if (phase === "stopped") {
            progressEl.textContent = `${completed} / ${tot} (stopped)`;
          } else if (phase === "done") {
            progressEl.textContent = `${completed} / ${tot} (complete)`;
          }
        },
      });

      lastLog = log;
      if (notesInput && log.notes) {
        notesInput.value = log.notes;
      }
      renderSummaryTable(tableBodyEl, log, positionsById);
      if (resultsWrapEl) resultsWrapEl.hidden = false;
    } catch (err) {
      if (errorEl) {
        errorEl.textContent = `Benchmark error: ${err?.message || err}`;
        errorEl.hidden = false;
      }
    } finally {
      activeController = null;
      startBtn.disabled = false;
      repeatsInput.disabled = false;
      stopBtn.hidden = true;
    }
  });

  stopBtn.addEventListener("click", () => {
    if (activeController) {
      stopBtn.disabled = true;
      activeController.abort();
    }
  });

  if (downloadBtn) {
    downloadBtn.addEventListener("click", () => {
      if (!lastLog) return;
      if (modelVersionInput && lastLog.backend?.modelVersion) {
        const mv = modelVersionInput.value.trim();
        lastLog.backend.modelVersion.userReported = mv.length > 0 ? mv : null;
      }
      if (notesInput) {
        const n = notesInput.value.trim();
        lastLog.notes = n.length > 0 ? n : null;
      }
      downloadJson(lastLog);
    });
  }
}
