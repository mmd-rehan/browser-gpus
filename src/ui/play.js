import {
  emptyBoard,
  toMove,
  applyMove,
  winner,
  winningLine,
  isDraw,
  isTerminal,
} from "../game.js";
import { createMockBackend } from "../backends/mock.js";
import { createBuiltinBackend } from "../backends/builtin.js";
import { askModelForMove } from "../engine.js";
import { detectEnvironment } from "../env.js";
import { initBenchmarkUI } from "./bench.js";

const MAX_ATTEMPTS = 3;

/**
 * Formats an accessible label for a board cell.
 * @param {number} index 0..8
 * @param {string} ch "X" | "O" | "."
 * @returns {string}
 */
function cellAriaLabel(index, ch) {
  const row = Math.floor(index / 3) + 1;
  const col = (index % 3) + 1;
  const state = ch === "." ? "empty" : ch;
  return `Row ${row}, column ${col}, ${state}`;
}

/**
 * Formats a rejected attempt into a plain-language reason.
 * @param {{ attempt: number, parse: string, proposedCell: number | null, legality: string, error: { name: string, message: string } | null }} att
 * @returns {string}
 */
function describeRejectedAttempt(att) {
  if (att.parse === "error") {
    const detail = att.error ? `${att.error.name}: ${att.error.message}` : "unknown error";
    return `Attempt ${att.attempt}: error (${detail})`;
  }
  if (att.parse === "invalid-json") {
    return `Attempt ${att.attempt}: reply was not valid JSON`;
  }
  if (att.parse === "schema-mismatch") {
    return `Attempt ${att.attempt}: reply did not match the JSON schema`;
  }
  if (att.legality === "occupied") {
    return `Attempt ${att.attempt}: proposed cell ${att.proposedCell}, which is taken`;
  }
  if (att.legality === "out-of-range") {
    return `Attempt ${att.attempt}: proposed cell ${att.proposedCell}, which is out of range (1-9)`;
  }
  return `Attempt ${att.attempt}: rejected (${att.parse} / ${att.legality})`;
}

/**
 * Formats the small timing summary line for the explanation card.
 * @param {{ attempts: Array<{ ttftMs: number | null, totalMs: number }> }} record
 * @returns {string}
 */
function formatAttemptMeta(record) {
  const last = record.attempts[record.attempts.length - 1];
  const totalStr = last ? `${Math.round(last.totalMs)} ms` : "not available";
  const ttftStr =
    last && last.ttftMs !== null
      ? `first token ${Math.round(last.ttftMs)} ms`
      : "first token not available";
  return `attempt ${record.attempts.length} of ${MAX_ATTEMPTS} · ${totalStr} · ${ttftStr}`;
}

/**
 * Formats detected browser name + version using env.js.
 * @returns {Promise<string>}
 */
async function detectedBrowserLine() {
  const env = await detectEnvironment();
  const ver = env.browser.fullVersion ?? "unknown version";
  return `Detected browser: ${env.browser.name} ${ver}`;
}

function initApp() {
  const badgeEl = document.getElementById("backend-badge");
  const downloadScreenEl = document.getElementById("screen-download");
  const downloadBtn = document.getElementById("download-model-btn");
  const downloadProgressWrap = document.getElementById("download-progress-wrap");
  const downloadProgressEl = document.getElementById("download-progress");
  const downloadProgressLabel = document.getElementById("download-progress-label");
  const downloadErrorEl = document.getElementById("download-error");

  const unsupportedScreenEl = document.getElementById("screen-unsupported");
  const unsupportedReasonEl = document.getElementById("unsupported-reason");
  const unsupportedBrowserEl = document.getElementById("unsupported-browser");

  const panelPlayEl = document.getElementById("panel-play");
  const panelBenchEl = document.getElementById("panel-bench");
  const tabs = Array.from(document.querySelectorAll('[role="tab"]'));

  const boardEl = document.getElementById("board");
  const statusEl = document.getElementById("game-status");
  const newGameBtn = document.getElementById("new-game-btn");
  const pickXBtn = document.getElementById("pick-x-btn");
  const pickOBtn = document.getElementById("pick-o-btn");
  const stopBtn = document.getElementById("stop-move-btn");
  const retryModelBtn = document.getElementById("retry-model-btn");
  const explanationCardEl = document.getElementById("explanation-card");
  const explanationTextEl = document.getElementById("explanation-text");
  const explanationMetaEl = document.getElementById("explanation-meta");
  const rejectedBoxEl = document.getElementById("rejected-attempts");
  const rejectedListEl = document.getElementById("rejected-attempts-list");
  const gameLogListEl = document.getElementById("game-log-list");

  if (!boardEl || !statusEl || !newGameBtn) {
    return;
  }

  /** @type {any} */
  let activeBackend = null;
  let activeTab = "play";
  let backendReady = false;

  let board = emptyBoard();
  /** @type {"X" | "O"} */
  let humanMark = "X";
  /** @type {"X" | "O"} */
  let modelMark = "O";
  let isModelThinking = false;
  let modelStopped = false;
  let moveSeq = 0;
  let gameCounter = 1;
  let currentGameId = `game-${gameCounter}`;
  /** @type {AbortController | null} */
  let activeAbortController = null;
  /** @type {string[]} */
  let gameLogEntries = [];

  /** @type {HTMLButtonElement[]} */
  const cellButtons = [];

  for (let i = 0; i < 9; i += 1) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cell";
    btn.dataset.cell = String(i);
    btn.addEventListener("click", () => handleCellClick(i));
    btn.addEventListener("keydown", (event) => handleCellKeydown(event, i));
    boardEl.appendChild(btn);
    cellButtons.push(btn);
  }

  function showTab(tabKey) {
    activeTab = tabKey;
    for (const tab of tabs) {
      const selected = tab.dataset.tab === tabKey;
      tab.classList.toggle("is-active", selected);
      tab.setAttribute("aria-selected", String(selected));
    }
    if (!backendReady) {
      return;
    }
    if (panelPlayEl) {
      panelPlayEl.hidden = tabKey !== "play";
    }
    if (panelBenchEl) {
      panelBenchEl.hidden = tabKey !== "bench";
    }
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => showTab(tab.dataset.tab));
  }

  function showOnlyScreen(name) {
    if (downloadScreenEl) downloadScreenEl.hidden = name !== "download";
    if (unsupportedScreenEl) unsupportedScreenEl.hidden = name !== "unsupported";
    if (panelPlayEl) panelPlayEl.hidden = name !== "ready" || activeTab !== "play";
    if (panelBenchEl) panelBenchEl.hidden = name !== "ready" || activeTab !== "bench";
  }

  function clearExplanationCard() {
    if (!explanationCardEl || !explanationTextEl || !explanationMetaEl || !rejectedBoxEl || !rejectedListEl) {
      return;
    }
    explanationCardEl.hidden = true;
    explanationTextEl.textContent = "";
    explanationMetaEl.textContent = "";
    rejectedListEl.innerHTML = "";
    rejectedBoxEl.hidden = true;
  }

  function renderExplanationCard(record) {
    if (!explanationCardEl || !explanationTextEl || !explanationMetaEl || !rejectedBoxEl || !rejectedListEl) {
      return;
    }
    explanationCardEl.hidden = false;
    if (record.fallbackApplied) {
      explanationTextEl.textContent =
        "The model didn't give a legal move after 3 tries. The app played a random legal move for it.";
    } else {
      explanationTextEl.textContent = record.explanation ?? "";
    }
    explanationMetaEl.textContent = formatAttemptMeta(record);

    const rejected = record.attempts.filter(
      (att) => !(att.parse === "ok" && att.legality === "legal")
    );
    rejectedListEl.innerHTML = "";
    if (rejected.length > 0) {
      for (const att of rejected) {
        const li = document.createElement("li");
        li.textContent = describeRejectedAttempt(att);
        rejectedListEl.appendChild(li);
      }
      rejectedBoxEl.hidden = false;
    } else {
      rejectedBoxEl.hidden = true;
    }
  }

  function renderGameLog() {
    if (!gameLogListEl) return;
    gameLogListEl.innerHTML = "";
    for (const entry of gameLogEntries) {
      const li = document.createElement("li");
      li.textContent = entry;
      gameLogListEl.appendChild(li);
    }
  }

  function renderMarkPicker() {
    if (!pickXBtn || !pickOBtn) return;
    const xSelected = humanMark === "X";
    pickXBtn.classList.toggle("is-selected", xSelected);
    pickXBtn.setAttribute("aria-checked", String(xSelected));
    pickOBtn.classList.toggle("is-selected", !xSelected);
    pickOBtn.setAttribute("aria-checked", String(!xSelected));
  }

  function renderStatus(thinkingText = "Model is thinking…") {
    const win = winner(board);
    const draw = isDraw(board);

    if (isModelThinking) {
      statusEl.textContent = thinkingText;
    } else if (modelStopped) {
      statusEl.textContent = "Model move stopped.";
    } else if (win) {
      statusEl.textContent = win === humanMark ? "You win" : "Model wins";
    } else if (draw) {
      statusEl.textContent = "Draw";
    } else {
      const turn = toMove(board);
      statusEl.textContent =
        turn === humanMark ? `Your turn (${humanMark})` : `Model's turn (${modelMark})`;
    }
  }

  function render(thinkingText) {
    const line = winningLine(board);
    const ended = isTerminal(board);
    const turn = ended ? null : toMove(board);
    const boardLocked =
      !backendReady || ended || isModelThinking || modelStopped || turn === modelMark;

    renderStatus(thinkingText);
    renderMarkPicker();

    boardEl.classList.toggle("is-thinking", isModelThinking);
    if (stopBtn) stopBtn.hidden = !isModelThinking;
    if (retryModelBtn) {
      retryModelBtn.hidden = !(backendReady && modelStopped && !isModelThinking && !ended);
    }

    for (let i = 0; i < 9; i += 1) {
      const ch = board[i];
      const btn = cellButtons[i];
      btn.textContent = ch === "." ? "" : ch;
      btn.setAttribute("aria-label", cellAriaLabel(i, ch));
      btn.classList.toggle("cell--x", ch === "X");
      btn.classList.toggle("cell--o", ch === "O");
      btn.classList.toggle("cell--win", Boolean(line && line.includes(i)));
      btn.setAttribute("aria-disabled", String(boardLocked || ch !== "."));
    }
  }

  function cancelPendingModelMove() {
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
    isModelThinking = false;
  }

  async function runModelTurn() {
    if (!activeBackend || isTerminal(board) || toMove(board) !== modelMark) {
      return;
    }
    cancelPendingModelMove();
    modelStopped = false;
    isModelThinking = true;
    const controller = new AbortController();
    activeAbortController = controller;
    render("Model is thinking…");

    try {
      const { record, cellToPlay } = await askModelForMove({
        backend: activeBackend,
        board,
        modelMark,
        maxAttempts: MAX_ATTEMPTS,
        mode: "game",
        meta: {
          seq: moveSeq,
          gameId: currentGameId,
          positionId: null,
          repeat: null,
        },
        signal: controller.signal,
        onUpdate: ({ attempt }) => {
          if (activeAbortController === controller && isModelThinking) {
            const label =
              attempt > 1
                ? `Model is thinking… (attempt ${attempt} of ${MAX_ATTEMPTS})`
                : "Model is thinking…";
            render(label);
          }
        },
      });

      if (activeAbortController !== controller) {
        return;
      }
      activeAbortController = null;
      isModelThinking = false;
      moveSeq += 1;

      if (cellToPlay !== null) {
        board = applyMove(board, cellToPlay, modelMark);
        const suffix = record.fallbackApplied
          ? " (random fallback)"
          : record.retries > 0
            ? ` (attempt ${record.attempts.length} of ${MAX_ATTEMPTS})`
            : "";
        gameLogEntries.push(`Model (${modelMark}) played cell ${cellToPlay + 1}${suffix}`);
        renderGameLog();
      }
      renderExplanationCard(record);
      render();
    } catch (err) {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
      isModelThinking = false;
      if (err && typeof err === "object" && "name" in err && err.name === "AbortError") {
        if (modelStopped) {
          render();
        }
        return;
      }
      statusEl.textContent = "Model move failed unexpectedly.";
      render();
    }
  }

  function handleCellClick(index) {
    if (!backendReady || isTerminal(board) || board[index] !== "." || isModelThinking || modelStopped) {
      return;
    }
    const mark = toMove(board);
    if (mark !== humanMark) {
      return;
    }
    board = applyMove(board, index, mark);
    gameLogEntries.push(`You (${humanMark}) played cell ${index + 1}`);
    renderGameLog();
    render();

    if (!isTerminal(board) && toMove(board) === modelMark) {
      void runModelTurn();
    }
  }

  function handleCellKeydown(event, index) {
    const row = Math.floor(index / 3);
    const col = index % 3;
    let nextRow = row;
    let nextCol = col;

    if (event.key === "ArrowRight") nextCol = (col + 1) % 3;
    else if (event.key === "ArrowLeft") nextCol = (col + 2) % 3;
    else if (event.key === "ArrowDown") nextRow = (row + 1) % 3;
    else if (event.key === "ArrowUp") nextRow = (row + 2) % 3;
    else return;

    event.preventDefault();
    cellButtons[nextRow * 3 + nextCol].focus();
  }

  function startNewGame({ focusBoard = false } = {}) {
    modelStopped = false;
    cancelPendingModelMove();
    board = emptyBoard();
    gameCounter += 1;
    currentGameId = `game-${gameCounter}`;
    gameLogEntries = [];
    renderGameLog();
    clearExplanationCard();
    render();
    if (focusBoard) {
      cellButtons[0].focus();
    }
    if (backendReady && modelMark === "X") {
      void runModelTurn();
    }
  }

  if (pickXBtn && pickOBtn) {
    pickXBtn.addEventListener("click", () => {
      if (humanMark === "X") return;
      humanMark = "X";
      modelMark = "O";
      startNewGame();
    });
    pickOBtn.addEventListener("click", () => {
      if (humanMark === "O") return;
      humanMark = "O";
      modelMark = "X";
      startNewGame();
    });
  }

  if (stopBtn) {
    stopBtn.addEventListener("click", () => {
      if (!isModelThinking) return;
      modelStopped = true;
      cancelPendingModelMove();
      render();
    });
  }

  if (retryModelBtn) {
    retryModelBtn.addEventListener("click", () => {
      if (!backendReady || isModelThinking || isTerminal(board)) return;
      void runModelTurn();
    });
  }

  newGameBtn.addEventListener("click", () => {
    startNewGame({ focusBoard: true });
  });

  function enterReady(backend, badgeText, badgeClass) {
    activeBackend = backend;
    backendReady = true;
    if (badgeEl) {
      badgeEl.textContent = badgeText;
      badgeEl.classList.remove("badge--mock", "badge--builtin");
      if (badgeClass) badgeEl.classList.add(badgeClass);
    }
    showOnlyScreen("ready");
    render();
  }

  async function startup() {
    const params = new URLSearchParams(window.location.search);
    if (params.get("mock") === "1") {
      const mock = createMockBackend({ seed: 1 });
      await mock.prepare();
      enterReady(mock, "MOCK BACKEND (not a model)", "badge--mock");
      return;
    }

    const builtin = createBuiltinBackend();
    let probe;
    try {
      probe = await builtin.probe();
    } catch (err) {
      probe = {
        apiPresent: false,
        availability: null,
        details: { reason: String(err) },
      };
    }

    if (!probe.apiPresent || probe.availability === "unavailable") {
      if (badgeEl) badgeEl.textContent = "Not supported";
      if (unsupportedReasonEl) {
        unsupportedReasonEl.textContent = !probe.apiPresent
          ? "LanguageModel is not available in this browser."
          : "Chrome reports the built-in model is unavailable on this device.";
      }
      if (unsupportedBrowserEl) {
        unsupportedBrowserEl.textContent = await detectedBrowserLine();
      }
      showOnlyScreen("unsupported");
      return;
    }

    if (probe.availability === "available") {
      try {
        await builtin.prepare();
        enterReady(builtin, "Built-in model (Chrome Prompt API)", "badge--builtin");
      } catch (err) {
        if (badgeEl) badgeEl.textContent = "Not supported";
        if (unsupportedReasonEl) {
          unsupportedReasonEl.textContent = `Could not create a built-in model session: ${err?.message || err}`;
        }
        if (unsupportedBrowserEl) {
          unsupportedBrowserEl.textContent = await detectedBrowserLine();
        }
        showOnlyScreen("unsupported");
      }
      return;
    }

    // "downloadable" or "downloading"
    if (badgeEl) badgeEl.textContent = `Built-in model (${probe.availability})`;
    showOnlyScreen("download");

    if (downloadBtn) {
      downloadBtn.addEventListener("click", async () => {
        downloadBtn.disabled = true;
        if (downloadErrorEl) downloadErrorEl.hidden = true;
        if (downloadProgressWrap) downloadProgressWrap.hidden = false;
        try {
          await builtin.prepare({
            onProgress({ loaded, total }) {
              const ratio = total > 0 ? Math.min(1, Math.max(0, loaded / total)) : 0;
              const pct = Math.round(ratio * 100);
              if (downloadProgressEl) downloadProgressEl.value = pct;
              if (downloadProgressLabel) downloadProgressLabel.textContent = `${pct}%`;
            },
          });
          enterReady(builtin, "Built-in model (Chrome Prompt API)", "badge--builtin");
        } catch (err) {
          downloadBtn.disabled = false;
          if (downloadErrorEl) {
            downloadErrorEl.textContent = `Download failed: ${err?.message || err}`;
            downloadErrorEl.hidden = false;
          }
        }
      });
    }
  }

  initBenchmarkUI({ getBackend: () => activeBackend });
  void startup();
}

initApp();
