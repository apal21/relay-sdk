import type { RelaySubmission } from "./types";

function read<T>(getter: () => T): T | undefined {
  try { return getter(); } catch { return undefined; }
}

function put<T, K extends keyof T>(target: T, key: K, value: T[K]): void {
  if (value !== undefined) target[key] = value;
}

function number(getter: () => unknown, allowZero = false, integer = false): number | undefined {
  const value = read(getter);
  return typeof value === "number" && Number.isFinite(value) && value <= Number.MAX_SAFE_INTEGER && (allowZero ? value >= 0 : value > 0) && (!integer || Number.isSafeInteger(value)) ? value : undefined;
}

function boolean(getter: () => unknown): boolean | undefined {
  const value = read(getter);
  return typeof value === "boolean" ? value : undefined;
}

function media<T extends string>(feature: string, values: readonly T[]): T | undefined {
  return values.find(value => read(() => window.matchMedia(`(${feature}: ${value})`).matches) === true);
}

export function snapshotDevice(): RelaySubmission["device"] {
  const width = number(() => window.innerWidth, true, true);
  const height = number(() => window.innerHeight, true, true);
  const scale = number(() => window.devicePixelRatio);
  const device: RelaySubmission["device"] = {};
  if (width !== undefined && height !== undefined && scale !== undefined) {
    device.viewport = { width, height, scale, orientation: width > height ? "landscape" : "portrait" };
  }
  const userAgent = read(() => navigator.userAgent);
  const language = read(() => navigator.language);
  if (typeof userAgent === "string" && userAgent) device.userAgent = userAgent;
  if (typeof language === "string" && language) device.language = language;
  put(device, "online", boolean(() => navigator.onLine));
  put(device, "hardwareConcurrency", number(() => navigator.hardwareConcurrency, false, true));
  put(device, "deviceMemoryGiB", number(() => (navigator as Navigator & { deviceMemory?: unknown }).deviceMemory));
  put(device, "maxTouchPoints", number(() => navigator.maxTouchPoints, true, true));
  const screen = read(() => window.screen);
  if (screen) {
    for (const [source, field] of [["width", "screenWidth"], ["height", "screenHeight"], ["availWidth", "screenAvailableWidth"], ["availHeight", "screenAvailableHeight"], ["colorDepth", "colorDepth"]] as const) {
      put(device, field, number(() => screen[source], false, true));
    }
  }
  put(device, "appearance", media("prefers-color-scheme", ["light", "dark"]));
  put(device, "contrast", media("prefers-contrast", ["more", "less", "custom", "no-preference"]));
  put(device, "pointer", media("pointer", ["fine", "coarse", "none"]));
  const motion = media("prefers-reduced-motion", ["reduce", "no-preference"]);
  const colors = media("forced-colors", ["active", "none"]);
  const hover = media("hover", ["hover", "none"]);
  if (motion !== undefined) device.reducedMotion = motion === "reduce";
  if (colors !== undefined) device.forcedColors = colors === "active";
  if (hover !== undefined) device.hover = hover === "hover";
  const direction = read(() => document.documentElement.dir);
  if (direction === "ltr" || direction === "rtl") device.layoutDirection = direction;
  const visual = read(() => window.visualViewport);
  if (visual) {
    const width = number(() => visual.width);
    const height = number(() => visual.height);
    const scale = number(() => visual.scale);
    if (width !== undefined && height !== undefined && scale !== undefined) {
      const snapshot: NonNullable<RelaySubmission["device"]["visualViewport"]> = { width, height, scale };
      for (const key of ["offsetLeft", "offsetTop"] as const) {
        const value = read(() => visual[key]);
        if (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER) snapshot[key] = value;
      }
      device.visualViewport = snapshot;
    }
  }
  put(device, "secureContext", boolean(() => window.isSecureContext));
  put(device, "crossOriginIsolated", boolean(() => window.crossOriginIsolated));
  const connection = read(() => (navigator as Navigator & { connection?: { effectiveType?: unknown; rtt?: unknown; downlink?: unknown; saveData?: unknown } }).connection);
  if (connection) {
    const type = read(() => connection.effectiveType);
    if (type === "slow-2g" || type === "2g" || type === "3g" || type === "4g") device.networkEffectiveType = type;
    put(device, "networkRttMs", number(() => connection.rtt, true));
    put(device, "networkDownlinkMbps", number(() => connection.downlink, true));
    put(device, "networkSaveData", boolean(() => connection.saveData));
  }
  return device;
}
