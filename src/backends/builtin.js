/**
 * Chrome Prompt API (LanguageModel) backend.
 * Never passes temperature or topK. Feature-detects all optional properties.
 */

import { SYSTEM_PROMPT, RESPONSE_SCHEMA } from "../prompt.js";

export const AVAILABILITY_OPTIONS = Object.freeze({
  expectedInputs: Object.freeze([
    Object.freeze({ type: "text", languages: Object.freeze(["en"]) }),
  ]),
  expectedOutputs: Object.freeze([
    Object.freeze({ type: "text", languages: Object.freeze(["en"]) }),
  ]),
});

/**
 * Rounds a number to 0.1 ms precision.
 * @param {number} n
 * @returns {number}
 */
function round1(n) {
  return Math.round(n * 10) / 10;
}

/**
 * Creates a backend backed by Chrome's built-in LanguageModel (Prompt API).
 * Accepts an optional injected `languageModel` for offline unit testing.
 *
 * @param {{ languageModel?: any }} [options]
 */
export function createBuiltinBackend(options = {}) {
  const hasInjected = Object.prototype.hasOwnProperty.call(options, "languageModel");

  function getApi() {
    if (hasInjected) {
      return options.languageModel;
    }
    return typeof globalThis.LanguageModel !== "undefined"
      ? globalThis.LanguageModel
      : undefined;
  }

  /** @type {any} */
  let baseSession = null;
  let apiPresent = false;
  /** @type {string | null} */
  let lastAvailability = null;
  /** @type {string | null} */
  let samplingMode = null;
  /** @type {number | null} */
  let contextWindow = null;
  /** @type {string | null} */
  let userReportedVersion = null;
  let downloadTriggered = false;
  /** @type {number | null} */
  let downloadMs = null;
  let createSessionMs = 0;

  return {
    id: "builtin-prompt-api",
    cohort: "builtin",

    /**
     * Checks whether the API is present and what availability state Chrome reports.
     * Never triggers a download and needs no user activation.
     */
    async probe() {
      const api = getApi();
      if (!api || typeof api.availability !== "function") {
        apiPresent = false;
        lastAvailability = null;
        return {
          apiPresent: false,
          availability: null,
          details: { reason: "LanguageModel is not available in this browser." },
        };
      }

      apiPresent = true;
      const availability = await api.availability({
        expectedInputs: [{ type: "text", languages: ["en"] }],
        expectedOutputs: [{ type: "text", languages: ["en"] }],
      });
      lastAvailability = typeof availability === "string" ? availability : String(availability);
      return {
        apiPresent: true,
        availability: lastAvailability,
        details: { options: AVAILABILITY_OPTIONS },
      };
    },

    /**
     * Creates the base session with SYSTEM_PROMPT in initialPrompts.
     * Call from a user click when availability is "downloadable" or "downloading".
     * @param {{ onProgress?: (info: { loaded: number, total: number }) => void, signal?: AbortSignal }} [prepareOptions]
     */
    async prepare(prepareOptions = {}) {
      const { onProgress, signal } = prepareOptions;
      const api = getApi();
      if (!api || typeof api.create !== "function") {
        throw new Error("LanguageModel API is not available.");
      }

      if (baseSession && typeof baseSession.destroy === "function") {
        try {
          baseSession.destroy();
        } catch {
          // Ignore destroy errors on previous base session.
        }
        baseSession = null;
      }

      downloadTriggered = false;
      downloadMs = null;
      /** @type {number | null} */
      let firstProgressAt = null;

      const createStart = performance.now();
      /** @type {Record<string, unknown>} */
      const createOpts = {
        expectedInputs: [{ type: "text", languages: ["en"] }],
        expectedOutputs: [{ type: "text", languages: ["en"] }],
        initialPrompts: [{ role: "system", content: SYSTEM_PROMPT }],
        monitor(m) {
          if (m && typeof m.addEventListener === "function") {
            m.addEventListener("downloadprogress", (e) => {
              if (!downloadTriggered) {
                downloadTriggered = true;
                firstProgressAt = performance.now();
              }
              if (typeof onProgress === "function") {
                const loaded = typeof e?.loaded === "number" ? e.loaded : 0;
                const total = typeof e?.total === "number" && e.total > 0 ? e.total : 1;
                onProgress({ loaded, total });
              }
            });
          }
        },
      };
      if (signal) {
        createOpts.signal = signal;
      }

      baseSession = await api.create(createOpts);
      const createEnd = performance.now();

      apiPresent = true;
      createSessionMs = round1(createEnd - createStart);
      if (downloadTriggered && firstProgressAt !== null) {
        downloadMs = round1(createEnd - firstProgressAt);
      }

      samplingMode =
        typeof baseSession.samplingMode === "string" ? baseSession.samplingMode : null;
      contextWindow =
        typeof baseSession.contextWindow === "number" && Number.isInteger(baseSession.contextWindow)
          ? baseSession.contextWindow
          : null;

      return {
        downloadTriggered,
        downloadMs,
        createSessionMs,
      };
    },

    /**
     * Opens an isolated per-move session by cloning the base session.
     * @param {{ signal?: AbortSignal }} [sessionOptions]
     */
    async openMoveSession(sessionOptions = {}) {
      if (!baseSession || typeof baseSession.clone !== "function") {
        throw new Error("Base LanguageModel session is not prepared.");
      }

      const clone = sessionOptions.signal
        ? await baseSession.clone({ signal: sessionOptions.signal })
        : await baseSession.clone();

      return {
        /**
         * @param {string} text
         * @param {{ schema?: object, signal?: AbortSignal, onChunk?: (chunk: string) => void }} [askOptions]
         */
        async ask(text, askOptions = {}) {
          const { schema = RESPONSE_SCHEMA, signal, onChunk } = askOptions;
          /** @type {Record<string, unknown>} */
          const promptOpts = {
            responseConstraint: schema,
          };
          if (signal) {
            promptOpts.signal = signal;
          }

          const t0 = performance.now();
          /** @type {number | null} */
          let ttftMs = null;
          let fullText = "";

          const stream = clone.promptStreaming(text, promptOpts);
          for await (const chunk of stream) {
            if (typeof chunk === "string" && chunk.length > 0) {
              if (ttftMs === null) {
                ttftMs = round1(performance.now() - t0);
              }
              fullText += chunk;
              if (typeof onChunk === "function") {
                onChunk(chunk);
              }
            }
          }

          const totalMs = round1(performance.now() - t0);
          return {
            text: fullText,
            ttftMs,
            totalMs,
          };
        },

        contextUsage() {
          return typeof clone.contextUsage === "number" ? clone.contextUsage : null;
        },

        async close() {
          if (clone && typeof clone.destroy === "function") {
            clone.destroy();
          }
        },
      };
    },

    /**
     * Sets optional user-reported model version (e.g. from chrome://on-device-internals).
     * @param {string | null | undefined} value
     */
    setUserReportedVersion(value) {
      const trimmed = typeof value === "string" ? value.trim() : "";
      userReportedVersion = trimmed.length > 0 ? trimmed : null;
    },

    describe() {
      return {
        id: "builtin-prompt-api",
        cohort: "builtin",
        apiPresent,
        availability: lastAvailability,
        availabilityOptions: {
          expectedInputs: [{ type: "text", languages: ["en"] }],
          expectedOutputs: [{ type: "text", languages: ["en"] }],
        },
        modelId: null,
        modelVersion: {
          exposedByApi: false,
          userReported: userReportedVersion,
        },
        libraryVersion: null,
        sessionOptions: {
          expectedInputs: [{ type: "text", languages: ["en"] }],
          expectedOutputs: [{ type: "text", languages: ["en"] }],
          initialPrompts: [{ role: "system", content: SYSTEM_PROMPT }],
        },
        samplingMode,
        contextWindow,
        structuredOutput: "responseConstraint",
        setup: {
          downloadTriggered,
          downloadMs,
          createSessionMs,
        },
      };
    },

    async dispose() {
      if (baseSession && typeof baseSession.destroy === "function") {
        baseSession.destroy();
      }
      baseSession = null;
    },
  };
}
