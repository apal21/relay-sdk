import { afterEach, beforeEach, expect, it } from "vitest";
import { snapshotDevice } from "../src/metadata";

const restores: (() => void)[] = [];
function property(target: object, key: string, value: unknown, getter = false): void {
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...(getter ? { get: value as () => unknown } : { value }) });
  restores.push(() => { if (previous) Object.defineProperty(target, key, previous); else Reflect.deleteProperty(target, key); });
}
function media(...matches: string[]): void {
  property(window, "matchMedia", (query: string) => ({ matches: matches.includes(query) }));
}
const core = () => ({ viewport: { width: innerWidth, height: innerHeight, scale: devicePixelRatio || 1, orientation: innerWidth > innerHeight ? "landscape" : "portrait" } });

beforeEach(() => {
  for (const key of ["userAgent", "language", "onLine", "hardwareConcurrency", "deviceMemory", "maxTouchPoints", "connection"]) property(navigator, key, undefined);
  for (const key of ["screen", "visualViewport", "matchMedia", "isSecureContext", "crossOriginIsolated"]) property(window, key, undefined);
  property(document.documentElement, "dir", "");
});
afterEach(() => { for (const restore of restores.splice(0).reverse()) restore(); });

it("snapshots only the documented optional values and keeps CSS screen units separate from viewport scale", () => {
  property(navigator, "userAgent", "Reduced browser identity");
  property(navigator, "language", "en-US");
  property(navigator, "onLine", true);
  property(navigator, "hardwareConcurrency", 16);
  property(navigator, "deviceMemory", 32);
  property(navigator, "maxTouchPoints", 5);
  property(window, "screen", { width: 1920, height: 1080, availWidth: 1900, availHeight: 1000, colorDepth: 24 });
  property(window, "visualViewport", { width: 480, height: 300, scale: 2, offsetLeft: -2.5, offsetTop: 10 });
  property(window, "isSecureContext", true);
  property(window, "crossOriginIsolated", false);
  property(document.documentElement, "dir", "rtl");
  property(navigator, "connection", { effectiveType: "4g", rtt: 25, downlink: 1.5, saveData: true });
  media("(prefers-color-scheme: dark)", "(prefers-reduced-motion: reduce)", "(prefers-contrast: custom)", "(forced-colors: active)", "(pointer: coarse)", "(hover: hover)");
  expect(snapshotDevice()).toEqual({
    ...core(), userAgent: "Reduced browser identity", language: "en-US", online: true,
    hardwareConcurrency: 16, deviceMemoryGiB: 32, maxTouchPoints: 5,
    screenWidth: 1920, screenHeight: 1080, screenAvailableWidth: 1900, screenAvailableHeight: 1000, colorDepth: 24,
    visualViewport: { width: 480, height: 300, scale: 2, offsetLeft: -2.5, offsetTop: 10 },
    appearance: "dark", reducedMotion: true, contrast: "custom", forcedColors: true, pointer: "coarse", hover: true,
    layoutDirection: "rtl", secureContext: true, crossOriginIsolated: false,
    networkEffectiveType: "4g", networkRttMs: 25, networkDownlinkMbps: 1.5, networkSaveData: true,
  });
});

it("keeps valid zero and false readings without inventing defaults for unsupported media features", () => {
  property(navigator, "maxTouchPoints", 0);
  property(navigator, "onLine", false);
  property(navigator, "connection", { effectiveType: "slow-2g", rtt: 0, downlink: 0, saveData: false });
  property(window, "isSecureContext", false);
  media();
  expect(snapshotDevice()).toEqual({ ...core(), maxTouchPoints: 0, online: false, secureContext: false, networkEffectiveType: "slow-2g", networkRttMs: 0, networkDownlinkMbps: 0, networkSaveData: false });
  media("(prefers-color-scheme: light)", "(prefers-reduced-motion: no-preference)", "(prefers-contrast: no-preference)", "(forced-colors: none)", "(pointer: none)", "(hover: none)");
  expect(snapshotDevice()).toMatchObject({ appearance: "light", reducedMotion: false, contrast: "no-preference", forcedColors: false, pointer: "none", hover: false });
});

it("omits invalid readings, unknown enums and incomplete visual viewports", () => {
  property(navigator, "hardwareConcurrency", 1.5);
  property(navigator, "deviceMemory", Infinity);
  property(navigator, "maxTouchPoints", -1);
  property(navigator, "onLine", "true");
  property(navigator, "connection", { effectiveType: "5g", rtt: -1, downlink: NaN, saveData: 0 });
  property(window, "screen", { width: 0, height: -2, availWidth: Infinity, availHeight: NaN, colorDepth: "24" });
  property(window, "visualViewport", { width: 100, height: 100, scale: 0, offsetLeft: 0, offsetTop: 0 });
  property(window, "isSecureContext", 1);
  property(window, "crossOriginIsolated", "false");
  property(document.documentElement, "dir", "auto");
  media();
  expect(snapshotDevice()).toEqual(core());
});

it.each([1.5, Number.MAX_SAFE_INTEGER + 1])("omits malformed integer-only device readings (%s)", value => {
  property(navigator, "hardwareConcurrency", value);
  property(navigator, "maxTouchPoints", value);
  property(window, "screen", { width: value, height: value, availWidth: value, availHeight: value, colorDepth: value });
  expect(snapshotDevice()).toEqual(core());
});

it("rejects unsafe numeric magnitudes while preserving fractional network and viewport hints", () => {
  property(navigator, "deviceMemory", Number.MAX_SAFE_INTEGER + 1);
  property(navigator, "connection", { rtt: 25.5, downlink: Number.MAX_SAFE_INTEGER + 1 });
  property(window, "visualViewport", { width: 300.5, height: 200.25, scale: 1.5, offsetLeft: -(Number.MAX_SAFE_INTEGER + 1), offsetTop: 0.5 });
  expect(snapshotDevice()).toEqual({ ...core(), networkRttMs: 25.5, visualViewport: { width: 300.5, height: 200.25, scale: 1.5, offsetTop: 0.5 } });
});

it("isolates optional getter exceptions and reads existing optional identity fields once", () => {
  const fail = () => { throw new Error("Host getter failed"); };
  for (const key of ["hardwareConcurrency", "deviceMemory", "maxTouchPoints", "connection"]) property(navigator, key, fail, true);
  for (const key of ["screen", "visualViewport", "matchMedia", "isSecureContext", "crossOriginIsolated"]) property(window, key, fail, true);
  property(document.documentElement, "dir", fail, true);
  const reads = { userAgent: 0, language: 0, onLine: 0 };
  for (const [key, value] of [["userAgent", "Browser"], ["language", "en"], ["onLine", false]] as const) {
    property(navigator, key, () => { if (++reads[key] > 1) throw new Error("Read twice"); return value; }, true);
  }
  expect(snapshotDevice()).toEqual({ ...core(), userAgent: "Browser", language: "en", online: false });
  expect(reads).toEqual({ userAgent: 1, language: 1, onLine: 1 });
  for (const key of ["userAgent", "language", "onLine"]) property(navigator, key, fail, true);
  expect(snapshotDevice()).toEqual(core());
});

it.each(["innerWidth", "innerHeight", "devicePixelRatio"])("omits unavailable viewport data without losing other hints when %s throws", key => {
  property(window, key, () => { throw new Error("Viewport unavailable"); }, true);
  property(navigator, "language", "en-US");
  expect(snapshotDevice()).toEqual({ language: "en-US" });
});

it.each([0, -1, Infinity, NaN, "320"])("omits viewport when its dimensions or scale are invalid: %s", value => {
  property(window, "innerWidth", value); property(window, "innerHeight", value); property(window, "devicePixelRatio", value);
  property(navigator, "onLine", false);
  expect(snapshotDevice()).toEqual({ online: false });
});

it("preserves real zero viewport dimensions with a valid scale", () => {
  property(window, "innerWidth", 0); property(window, "innerHeight", 0); property(window, "devicePixelRatio", 1);
  expect(snapshotDevice()).toEqual({ viewport: { width: 0, height: 0, scale: 1, orientation: "portrait" } });
});

it("keeps independent fields when another getter in a browser service fails", () => {
  const screen = { height: 1080, availWidth: 1900, availHeight: 1000, colorDepth: 24 };
  const connection = { effectiveType: "3g", downlink: 0, saveData: false };
  const visual = { width: 300, height: 200, scale: 1, offsetLeft: 0, offsetTop: Infinity };
  Object.defineProperty(screen, "width", { get() { throw new Error("Unavailable"); } });
  Object.defineProperty(connection, "rtt", { get() { throw new Error("Unavailable"); } });
  property(window, "screen", screen);
  property(navigator, "connection", connection);
  property(window, "visualViewport", visual);
  expect(snapshotDevice()).toEqual({ ...core(), screenHeight: 1080, screenAvailableWidth: 1900, screenAvailableHeight: 1000, colorDepth: 24, networkEffectiveType: "3g", networkDownlinkMbps: 0, networkSaveData: false, visualViewport: { width: 300, height: 200, scale: 1, offsetLeft: 0 } });
});
