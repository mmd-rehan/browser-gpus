/**
 * Deterministic scripted mock backend (docs/METHODOLOGY.md §6.1).
 * Uses a seeded PRNG so runs are reproducible across instances.
 */

/**
 * Mulberry32 deterministic PRNG returning values in [0, 1).
 * @param {number} seed
 * @returns {() => number}
 */
function createRng(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Creates a standard AbortError that works identically in Node and browsers.
 * @param {AbortSignal | undefined} signal
 * @returns {Error}
 */
function makeAbortError(signal) {
  if (signal && signal.reason instanceof Error && signal.reason.name === "AbortError") {
    return signal.reason;
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

/**
 * Abortable delay helper.
 * @param {number} ms
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<void>}
 */
function delay(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(makeAbortError(signal));
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError(signal));
    };
    const timer = setTimeout(() => {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      resolve();
    }, ms);
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

/**
 * Rounds a number to 0.1 ms precision.
 * @param {number} n
 * @returns {number}
 */
function round1(n) {
  return Math.round(n * 10) / 10;
}

/**
 * Extracts the 9-char board string from a move prompt built by buildMovePrompt().
 * @param {string} text
 * @returns {string}
 */
function extractBoardFromPrompt(text) {
  const match = text.match(/Board:\n([^\n]+)\n([^\n]+)\n([^\n]+)/);
  if (!match) {
    return ".........";
  }
  const chars = [];
  for (let r = 1; r <= 3; r += 1) {
    const parts = match[r].split("|").map((s) => s.trim());
    for (const part of parts) {
      if (part === "X" || part === "O") {
        chars.push(part);
      } else {
        chars.push(".");
      }
    }
  }
  return chars.length === 9 ? chars.join("") : ".........";
}

/**
 * Returns the lowest-numbered empty cell (1-based) or 1 if none.
 * @param {string} board
 * @returns {number}
 */
function lowestEmptyCell(board) {
  for (let i = 0; i < 9; i += 1) {
    if (board[i] === ".") {
      return i + 1;
    }
  }
  return 1;
}

/**
 * Returns the lowest-numbered occupied cell (1-based) or null if board is empty.
 * @param {string} board
 * @returns {number | null}
 */
function lowestOccupiedCell(board) {
  for (let i = 0; i < 9; i += 1) {
    if (board[i] === "X" || board[i] === "O") {
      return i + 1;
    }
  }
  return null;
}

/**
 * Default scripted mock reply.
 * @param {string} board
 * @param {number} attemptNumber 1-based
 * @param {number} k 0-based move counter
 * @returns {string}
 */
function defaultScript(board, attemptNumber, k) {
  if (attemptNumber === 1) {
    if (k % 5 === 4) {
      return "not json";
    }
    if (k % 3 === 2) {
      const occupied = lowestOccupiedCell(board);
      const cell = occupied !== null ? occupied : 10;
      return JSON.stringify({
        move: cell,
        explanation: "Mock: deliberate bad reply.",
      });
    }
  }
  const cell = lowestEmptyCell(board);
  return JSON.stringify({
    move: cell,
    explanation: "Mock: picked the lowest empty cell.",
  });
}

/**
 * Creates a deterministic scripted mock backend implementing the common backend interface.
 * @param {{
 *   seed?: number,
 *   script?: (board: string, attemptNumber: number, k: number) => string | Promise<string>,
 *   fast?: boolean
 * }} [options]
 */
export function createMockBackend(options = {}) {
  const seed = options.seed ?? 1;
  const scriptFn = options.script ?? defaultScript;
  const fast = Boolean(options.fast);
  const rng = createRng(seed);
  let moveCounter = 0;
  let createSessionMs = 0;

  return {
    id: "mock",
    cohort: "mock",

    async probe() {
      return {
        apiPresent: true,
        availability: "available",
        details: { seed },
      };
    },

    async prepare({ signal } = {}) {
      if (signal?.aborted) {
        throw makeAbortError(signal);
      }
      createSessionMs = 0;
      return {
        downloadTriggered: false,
        downloadMs: null,
        createSessionMs,
      };
    },

    async openMoveSession() {
      const k = moveCounter;
      moveCounter += 1;
      let attemptNumber = 0;
      let sessionBoard = ".........";
      let closed = false;

      return {
        /**
         * @param {string} text
         * @param {{ schema?: object, signal?: AbortSignal, onChunk?: (chunk: string) => void }} [askOptions]
         */
        async ask(text, askOptions = {}) {
          const { signal, onChunk } = askOptions;
          if (signal?.aborted) {
            throw makeAbortError(signal);
          }
          if (closed) {
            throw new Error("Mock session is already closed.");
          }

          attemptNumber += 1;
          if (attemptNumber === 1) {
            sessionBoard = extractBoardFromPrompt(text);
          }

          const ttftMs = round1(10 + rng() * 30);
          const totalMs = round1(50 + rng() * 100);
          const replyText = await scriptFn(sessionBoard, attemptNumber, k);

          if (!fast) {
            await delay(ttftMs, signal);
          } else if (signal?.aborted) {
            throw makeAbortError(signal);
          }

          if (replyText.length > 0 && typeof onChunk === "function") {
            const splitAt = Math.max(1, Math.floor(replyText.length / 2));
            onChunk(replyText.slice(0, splitAt));
            if (!fast) {
              await delay(Math.max(0, totalMs - ttftMs), signal);
            } else if (signal?.aborted) {
              throw makeAbortError(signal);
            }
            if (splitAt < replyText.length) {
              onChunk(replyText.slice(splitAt));
            }
          } else if (!fast) {
            await delay(Math.max(0, totalMs - ttftMs), signal);
          } else if (signal?.aborted) {
            throw makeAbortError(signal);
          }

          return {
            text: replyText,
            ttftMs: replyText.length > 0 ? ttftMs : null,
            totalMs,
          };
        },

        contextUsage() {
          return null;
        },

        async close() {
          closed = true;
        },
      };
    },

    describe() {
      return {
        id: "mock",
        cohort: "mock",
        apiPresent: true,
        availability: "available",
        availabilityOptions: null,
        modelId: null,
        modelVersion: {
          exposedByApi: false,
          userReported: null,
        },
        libraryVersion: null,
        sessionOptions: { seed },
        samplingMode: null,
        contextWindow: null,
        structuredOutput: "none",
        setup: {
          downloadTriggered: false,
          downloadMs: null,
          createSessionMs,
        },
      };
    },

    async dispose() {
      // Nothing to release for the mock backend.
    },
  };
}
