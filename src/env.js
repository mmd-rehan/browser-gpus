/**
 * Environment detection matching schema/run-log.v1.schema.json `environment` block.
 * Feature-detects everything; never estimates unavailable values (uses null).
 */

/**
 * Parses browser name, full version, and major version from uaData or userAgent.
 * @param {string} userAgent
 * @param {{ fullVersionList?: Array<{ brand: string, version: string }>, brands?: Array<{ brand: string, version: string }> } | null} uaData
 * @returns {{ name: string, fullVersion: string | null, majorVersion: number | null }}
 */
export function parseBrowserInfo(userAgent, uaData) {
  const list = Array.isArray(uaData?.fullVersionList) && uaData.fullVersionList.length > 0
    ? uaData.fullVersionList
    : Array.isArray(uaData?.brands)
      ? uaData.brands
      : null;

  if (list) {
    const preferred = [
      "Google Chrome",
      "Microsoft Edge",
      "Opera",
      "Brave",
      "Chromium",
    ];
    let picked = null;
    for (const wanted of preferred) {
      picked = list.find((entry) => entry && entry.brand === wanted);
      if (picked) break;
    }
    if (!picked) {
      picked = list.find(
        (entry) =>
          entry &&
          typeof entry.brand === "string" &&
          !/not.?a.?brand/i.test(entry.brand)
      );
    }
    if (picked && typeof picked.version === "string" && picked.version.length > 0) {
      const major = Number.parseInt(picked.version.split(".")[0], 10);
      return {
        name: picked.brand,
        fullVersion: picked.version,
        majorVersion: Number.isInteger(major) ? major : null,
      };
    }
  }

  if (typeof userAgent === "string" && userAgent.length > 0) {
    /** @type {Array<[RegExp, string]>} */
    const patterns = [
      [/Edg\/([0-9.]+)/, "Microsoft Edge"],
      [/OPR\/([0-9.]+)/, "Opera"],
      [/Chrome\/([0-9.]+)/, "Google Chrome"],
      [/Chromium\/([0-9.]+)/, "Chromium"],
      [/Firefox\/([0-9.]+)/, "Firefox"],
      [/Version\/([0-9.]+).*Safari\//, "Safari"],
    ];
    for (const [re, name] of patterns) {
      const m = userAgent.match(re);
      if (m) {
        const fullVersion = m[1];
        const major = Number.parseInt(fullVersion.split(".")[0], 10);
        return {
          name,
          fullVersion,
          majorVersion: Number.isInteger(major) ? major : null,
        };
      }
    }
  }

  return {
    name: "unknown",
    fullVersion: null,
    majorVersion: null,
  };
}

/**
 * Detects the current browser/device environment block for the run log.
 * Safe to call in both browsers and Node.
 */
export async function detectEnvironment() {
  const nav = typeof globalThis.navigator !== "undefined" ? globalThis.navigator : null;
  const userAgent = typeof nav?.userAgent === "string" ? nav.userAgent : "";

  /** @type {any} */
  let uaData = null;
  if (nav?.userAgentData && typeof nav.userAgentData.getHighEntropyValues === "function") {
    try {
      const raw = await nav.userAgentData.getHighEntropyValues([
        "fullVersionList",
        "platformVersion",
        "architecture",
        "bitness",
        "model",
      ]);
      uaData = {};
      if (Array.isArray(raw.brands)) uaData.brands = raw.brands;
      if (Array.isArray(raw.fullVersionList)) uaData.fullVersionList = raw.fullVersionList;
      if (typeof raw.platform === "string") uaData.platform = raw.platform;
      if (typeof raw.platformVersion === "string") uaData.platformVersion = raw.platformVersion;
      if (typeof raw.architecture === "string") uaData.architecture = raw.architecture;
      if (typeof raw.bitness === "string") uaData.bitness = raw.bitness;
      if (typeof raw.model === "string") uaData.model = raw.model;
      if (typeof raw.mobile === "boolean") uaData.mobile = raw.mobile;
    } catch {
      uaData = null;
    }
  }

  const browser = parseBrowserInfo(userAgent, uaData);

  const hardwareConcurrency =
    typeof nav?.hardwareConcurrency === "number" && Number.isInteger(nav.hardwareConcurrency)
      ? nav.hardwareConcurrency
      : null;

  const deviceMemoryGB =
    typeof nav?.deviceMemory === "number" && Number.isFinite(nav.deviceMemory)
      ? nav.deviceMemory
      : null;

  const gpuAvailable = Boolean(nav && "gpu" in nav && nav.gpu);
  /** @type {{ vendor: string, architecture: string, device: string, description: string } | null} */
  let adapterInfo = null;
  if (gpuAvailable && typeof nav.gpu.requestAdapter === "function") {
    try {
      const adapter = await nav.gpu.requestAdapter();
      const info = adapter?.info;
      if (info && typeof info === "object") {
        adapterInfo = {
          vendor: typeof info.vendor === "string" ? info.vendor : "",
          architecture: typeof info.architecture === "string" ? info.architecture : "",
          device: typeof info.device === "string" ? info.device : "",
          description: typeof info.description === "string" ? info.description : "",
        };
      }
    } catch {
      adapterInfo = null;
    }
  }

  const pressureSupported = typeof globalThis.PressureObserver === "function";
  const knownSources =
    pressureSupported && Array.isArray(globalThis.PressureObserver.knownSources)
      ? Array.from(globalThis.PressureObserver.knownSources).filter(
          (s) => typeof s === "string"
        )
      : [];

  const longTaskObserverSupported = Boolean(
    typeof globalThis.PerformanceObserver === "function" &&
      Array.isArray(globalThis.PerformanceObserver.supportedEntryTypes) &&
      globalThis.PerformanceObserver.supportedEntryTypes.includes("longtask")
  );

  const language = typeof nav?.language === "string" ? nav.language : "";

  return {
    userAgent,
    uaData,
    browser,
    hardwareConcurrency,
    deviceMemoryGB,
    webgpu: {
      available: gpuAvailable,
      adapterInfo,
    },
    computePressure: {
      supported: pressureSupported,
      knownSources,
    },
    longTaskObserverSupported,
    language,
  };
}
