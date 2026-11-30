import { expect, it } from "vitest";
import { snapshotPayload, utf8ByteSize } from "../src/payload";

it("wraps scalars, non-JSON numbers, bigint and dates without losing their type", () => {
  expect(snapshotPayload("hello")).toEqual({ type: "string", value: "hello", truncated: false });
  expect(snapshotPayload(null).value).toBeNull();
  expect(snapshotPayload(undefined).value).toEqual({ $type: "undefined" });
  expect(snapshotPayload(NaN).value).toEqual({ $type: "number", value: "NaN" });
  expect(snapshotPayload(123n).value).toEqual({ $type: "bigint", value: "123" });
  expect(snapshotPayload(new Date("2026-01-01T00:00:00Z")).value).toEqual({ $type: "date", value: "2026-01-01T00:00:00.000Z" });
});

it("preserves circular and shared reference paths", () => {
  const shared = { value: 42 }; const input: Record<string, unknown> = { shared, again: shared };
  input.self = input;
  expect(snapshotPayload(input).value).toEqual({ shared: { value: 42 }, again: { $ref: "#/shared" }, self: { $ref: "#" } });
});

it("captures errors, stacks, causes and extra fields with credential redaction", () => {
  const cause = new Error("original");
  const error = Object.assign(new TypeError("failed", { cause }), { code: "E_FAILED", tokenCount: 12, accessToken: "relay-test-access-token" });
  const result = snapshotPayload(error);
  expect(result.type).toBe("error");
  expect(result.value).toMatchObject({ $type: "error", name: "TypeError", message: "failed", stack: expect.stringContaining("failed"), cause: { message: "original" }, code: "E_FAILED", tokenCount: 12, accessToken: { $type: "redacted" } });
  expect(JSON.stringify(result)).not.toContain("relay-test-access-token");
});

it.each(["AbortError", "QuotaExceededError"])("preserves native %s details without invoking overridden getters", name => {
  const descriptor = Object.getOwnPropertyDescriptor(Error, "isError");
  try {
    for (const native of [true, false]) {
      if (native && descriptor) Object.defineProperty(Error, "isError", descriptor);
      else Object.defineProperty(Error, "isError", { configurable: true, value: undefined });
      for (const overridden of [false, true]) {
        const error = new DOMException("Synthetic browser failure", name);
        const code = error.code;
        if ("stack" in error) Object.defineProperty(error, "stack", { configurable: true, value: error.stack });
        let calls = 0;
        if (overridden) for (const key of ["name", "message", "code"]) Object.defineProperty(error, key, { get() { calls++; throw new Error("Must not read own getter"); } });
        const result = snapshotPayload(error);
        expect(result).toMatchObject({ type: "error", value: { name, message: "Synthetic browser failure", code } });
        expect(calls).toBe(0);
      }
    }
  } finally {
    if (descriptor) Object.defineProperty(Error, "isError", descriptor);
    else Reflect.deleteProperty(Error, "isError");
  }
});

it("preserves cross-window DOMException fields without native Error.isError", () => {
  const descriptor = Object.getOwnPropertyDescriptor(Error, "isError");
  const frame = document.createElement("iframe"); document.body.append(frame);
  Object.defineProperty(Error, "isError", { configurable: true, value: undefined });
  try {
    const realm = frame.contentWindow as Window & typeof globalThis;
    const error = new realm.DOMException("Foreign browser failure", "QuotaExceededError");
    expect(error).not.toBeInstanceOf(DOMException);
    for (const check of [undefined, () => false]) {
      Object.defineProperty(Error, "isError", { configurable: true, value: check });
      expect(snapshotPayload(error)).toMatchObject({ type: "error", value: { name: "QuotaExceededError", message: "Foreign browser failure", code: 22 } });
    }
  } finally {
    if (descriptor) Object.defineProperty(Error, "isError", descriptor);
    else Reflect.deleteProperty(Error, "isError");
    frame.remove();
  }
});

it("keeps ordinary Error accessors opaque when checking native exception fields", () => {
  const error = new Error("Synthetic failure");
  Object.defineProperty(error, "stack", { configurable: true, value: error.stack });
  let calls = 0;
  for (const key of ["name", "message", "code"]) Object.defineProperty(error, key, { get() { calls++; throw new Error("Must not read own getter"); } });
  expect(snapshotPayload(error).value).toMatchObject({ name: { $type: "accessor" }, message: { $type: "accessor" }, code: { $type: "accessor" } });
  expect(calls).toBe(0);
});

it("preserves foreign-window errors when native Error.isError is unavailable without invoking formatters", () => {
  const descriptor = Object.getOwnPropertyDescriptor(Error, "isError");
  const frame = document.createElement("iframe"); document.body.append(frame);
  Object.defineProperty(Error, "isError", { configurable: true, value: undefined });
  try {
    const realm = frame.contentWindow as Window & typeof globalThis;
    const error = new realm.TypeError("Foreign failure", { cause: new realm.Error("Foreign cause") });
    expect(error).not.toBeInstanceOf(Error);
    Object.defineProperty(error, "stack", { configurable: true, value: error.stack });
    let calls = 0;
    Object.defineProperty(error, Symbol.toStringTag, { get() { calls++; throw new Error("Must not read tag"); } });
    error.toString = () => { calls++; throw new Error("Must not stringify error"); };
    Object.defineProperty(error, "custom", { enumerable: true, get() { calls++; throw new Error("Must not read getter"); } });
    const result = snapshotPayload(error);
    expect(result).toMatchObject({ type: "error", value: { name: "TypeError", message: "Foreign failure", stack: expect.stringContaining("Foreign failure"), cause: { message: "Foreign cause" }, custom: { $type: "accessor" } } });
    expect(calls).toBe(0);
  } finally {
    if (descriptor) Object.defineProperty(Error, "isError", descriptor);
    else Reflect.deleteProperty(Error, "isError");
    frame.remove();
  }
});

it("never calls ordinary getters, toJSON or function name formatters", () => {
  let called = 0;
  const fn = function () {};
  Object.defineProperty(fn, "name", { value: { toString() { called++; return "unsafe"; } } });
  const input = { get value() { called++; throw new Error("getter"); }, toJSON() { called++; throw new Error("toJSON"); }, fn };
  const result = snapshotPayload(input);
  expect(() => JSON.stringify(result)).not.toThrow();
  expect(called).toBe(0);
  expect(result.value).toMatchObject({ value: { $type: "accessor" }, fn: { $type: "function", name: "" } });
});

it("handles maps, sets and binary metadata, including secret map keys", () => {
  const result = snapshotPayload({ map: new Map<unknown, unknown>([[1, "one"], ["password", "private"]]), set: new Set([1, 2]), bytes: new Uint8Array([1, 2, 3]) });
  expect(result.value).toMatchObject({ map: { $type: "map", values: [[1, "one"], ["password", { $type: "redacted" }]] }, set: { $type: "set", values: [1, 2] }, bytes: { $type: "bytes", byteLength: 3 } });
  const bytes = new Uint8Array(5);
  Object.defineProperty(bytes, "byteLength", { get() { throw new Error("Custom getter must not run"); } });
  expect(snapshotPayload(bytes).value).toEqual({ $type: "bytes", byteLength: 5 });
});

it("bounds depth, breadth, strings, huge integers and total wire bytes", () => {
  const deep: Record<string, unknown> = {}; let next = deep;
  for (let i = 0; i < 100; i++) { const child = {}; next.child = child; next = child; }
  for (const input of [deep, Array.from({ length: 10000 }, (_, index) => ({ index })), "🙂".repeat(100000), 10n ** 10000n]) {
    const result = snapshotPayload(input);
    expect(result.truncated).toBe(true);
    expect(utf8ByteSize(JSON.stringify(result))).toBeLessThanOrEqual(32 * 1024);
  }
});

it("marks an error truncated whenever its byte budget omits later details", () => {
  const error = new Error();
  for (const key of ["name", "message", "stack", "cause"]) Object.defineProperty(error, key, { value: "x".repeat(6067) });
  Object.defineProperty(error, "code", { value: "kept" });
  const payload = snapshotPayload(error);
  expect(payload.truncated || (payload.value as Record<string, unknown>).code === "kept").toBe(true);
});

it("converts revoked proxies and prototype-shaped keys into safe JSON", () => {
  const proxy = Proxy.revocable({}, {}); proxy.revoke();
  expect(() => JSON.stringify(snapshotPayload(proxy.proxy))).not.toThrow();
  const input = Object.create(null) as Record<string, unknown>; input.__proto__ = { allowed: true };
  expect(JSON.parse(JSON.stringify(snapshotPayload(input))).value.__proto__).toEqual({ allowed: true });
  expect(({} as Record<string, unknown>).allowed).toBeUndefined();
  const callback = Proxy.revocable(() => {}, {}); callback.revoke();
  expect(snapshotPayload({ good: 42, unreadable: callback.proxy }).value).toMatchObject({ good: 42, unreadable: { $type: "unavailable" } });
  const error = new Error("Keep this message");
  Object.defineProperty(error, "constructor", { value: callback.proxy });
  expect(snapshotPayload(error).value).toMatchObject({ message: "Keep this message" });
});
