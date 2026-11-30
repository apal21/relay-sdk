import type { DiagnosticData, JSONValue } from "./types";

const sensitive = /password|passwd|secret|token$|authorization|cookie|api.?key|private.?key/i;

export function utf8ByteSize(text: string): number {
  let bytes = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

/** Snapshot supplied data only. Never inspect the application heap or invoke toJSON. */
export function snapshotPayload(input: unknown): DiagnosticData {
  const seen = new WeakMap<object, string>();
  const started = Date.now();
  let remaining = 24 * 1024;
  let nodes = 0;
  let truncated = false;
  const size = (value: JSONValue) => utf8ByteSize(JSON.stringify(value));
  const full = () => remaining < 256 || nodes >= 500 || Date.now() - started > 25;
  const marker = (type: string): JSONValue => {
    const value = { $type: type };
    remaining -= size(value);
    return value;
  };
  const trim = (value: string, limit = 8192) => {
    let text = value.slice(0, limit);
    while (utf8ByteSize(text) > limit) text = text.slice(0, Math.floor(text.length * 0.75));
    if (text.length < value.length) truncated = true;
    if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
    return text;
  };
  const leaf = (value: JSONValue): JSONValue => {
    const bytes = size(value);
    if (bytes > remaining) { truncated = true; return marker("truncated"); }
    remaining -= bytes;
    return value;
  };
  const field = (object: object, key: PropertyKey, errorStack = false): unknown => {
    let current: object | null = object;
    for (let depth = 0; current && depth < 5; depth++, current = Object.getPrototypeOf(current)) {
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (!descriptor) continue;
      if ("value" in descriptor) return descriptor.value;
      if (typeof DOMException !== "undefined" && (key === "name" || key === "message" || key === "code")) {
        try {
          const getter = Object.getOwnPropertyDescriptor(DOMException.prototype, key)?.get;
          if (getter) return getter.call(object);
        } catch { /* Not a platform DOMException; keep ordinary accessors unread. */ }
      }
      // V8/Hermes can expose the runtime stack through a native accessor.
      if (errorStack && descriptor.get && Function.prototype.toString.call(descriptor.get).includes("[native code]")) return Reflect.get(object, key);
      return { $type: "accessor" };
    }
    return undefined;
  };
  const typeName = (value: object) => {
    const constructor = field(value, "constructor");
    const name = typeof constructor === "function" ? field(constructor, "name") : undefined;
    return typeof name === "string" ? trim(name, 128) : "object";
  };
  const isError = (value: unknown): value is Error => {
    const check = (Error as ErrorConstructor & { isError?: (value: unknown) => boolean }).isError;
    if (check ? check(value) : value instanceof Error) return true;
    if (!value || typeof value !== "object") return false;
    if (typeof DOMException !== "undefined" && (value instanceof DOMException || typeName(value) === "DOMException")) {
      try { Object.getOwnPropertyDescriptor(DOMException.prototype, "name")!.get!.call(value); return true; } catch {}
    }
    if (check) return false;
    let prototype: object | null = Object.getPrototypeOf(value);
    for (let depth = 0; prototype && depth < 5; depth++, prototype = Object.getPrototypeOf(prototype)) {
      const constructor = Object.getOwnPropertyDescriptor(prototype, "constructor")?.value;
      if (typeof constructor === "function" && Function.prototype.toString.call(constructor) === Function.prototype.toString.call(Error)) return true;
    }
    return false;
  };
  function walk(value: unknown, path: string, depth: number): JSONValue {
    if (++nodes > 500 || depth > 8 || full()) { truncated = true; return marker("truncated"); }
    if (value === null || typeof value === "boolean") return leaf(value);
    if (typeof value === "string") return leaf(trim(value));
    if (typeof value === "number") return Number.isFinite(value) ? leaf(value) : leaf({ $type: "number", value: String(value) });
    if (typeof value === "undefined") return marker("undefined");
    if (typeof value === "bigint") {
      if (value > 10n ** 1000n || value < -(10n ** 1000n)) { truncated = true; return marker("bigint-too-large"); }
      return leaf({ $type: "bigint", value: value.toString() });
    }
    if (typeof value === "symbol") return leaf({ $type: "symbol", value: trim(String(value)) });
    if (typeof value === "function") {
      try {
        const name = field(value, "name");
        return leaf({ $type: "function", name: typeof name === "string" ? trim(name, 128) : "" });
      } catch { return marker("unavailable"); }
    }
    const previous = seen.get(value);
    if (previous !== undefined) return leaf({ $ref: previous });
    seen.set(value, path);
    try {
      if (value instanceof Date) {
        const time = Date.prototype.getTime.call(value);
        return leaf({ $type: "date", value: Number.isFinite(time) ? Date.prototype.toISOString.call(value) : "Invalid Date" });
      }
      if (value instanceof Map || value instanceof Set) {
        const values: JSONValue[] = [];
        const map = value instanceof Map;
        const iterator = map ? Map.prototype.entries.call(value) : Set.prototype.values.call(value);
        remaining -= 40;
        for (const item of iterator) {
          if (values.length >= 50 || full()) { truncated = true; values.push(marker("truncated")); break; }
          const next = `${path}/values/${values.length}`;
          values.push(map && typeof item[0] === "string" && sensitive.test(item[0])
            ? [walk(item[0], `${next}/0`, depth + 1), marker("redacted")]
            : walk(item, next, depth + 1));
        }
        return { $type: map ? "map" : "set", values };
      }
      if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
        const prototype = value instanceof ArrayBuffer ? ArrayBuffer.prototype
          : value instanceof DataView ? DataView.prototype : Object.getPrototypeOf(Uint8Array.prototype);
        const length = Object.getOwnPropertyDescriptor(prototype, "byteLength")!.get!.call(value) as number;
        return leaf({ $type: "bytes", byteLength: length });
      }
      if (Array.isArray(value)) {
        const result: JSONValue[] = [];
        remaining -= 2;
        for (let index = 0; index < value.length; index++) {
          if (index >= 50 || full()) { truncated = true; result.push(marker("truncated")); break; }
          const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
          result.push(descriptor && "value" in descriptor ? walk(descriptor.value, `${path}/${index}`, depth + 1) : marker(descriptor ? "accessor" : "empty"));
          remaining--;
        }
        return result;
      }
      const result: Record<string, JSONValue> = Object.create(null);
      remaining -= 2;
      const error = isError(value);
      const name = error ? "error" : typeName(value);
      if (name !== "Object" && name !== "object") result.$type = leaf(name);
      let count = 0;
      const add = (key: string, entry: unknown) => {
        if (key.length > 128) { truncated = true; return; }
        remaining -= size(key) + 2;
        result[key] = sensitive.test(key) ? marker("redacted") : walk(entry, `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`, depth + 1);
        count++;
      };
      if (error) {
        for (const key of ["name", "message", "stack", "cause", "errors", "code"]) {
          if (full()) { truncated = true; break; }
          try { const entry = field(value, key, key === "stack"); if (entry !== undefined) add(key, entry); }
          catch { result[key] = marker("unavailable"); }
        }
      }
      for (const key in value) {
        if (count >= 50 || full()) { truncated = true; result.$truncated = true; break; }
        if (!Object.hasOwn(value, key) || Object.hasOwn(result, key)) continue;
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (descriptor) add(key, "value" in descriptor ? descriptor.value : { $type: "accessor" });
      }
      return result;
    } catch { return marker("unavailable"); }
  }
  let type: string;
  try { type = input === null ? "null" : isError(input) ? "error" : Array.isArray(input) ? "array" : typeof input; }
  catch { type = "unavailable"; }
  let value: JSONValue;
  try { value = walk(input, "#", 0); } catch { value = { $type: "unavailable" }; }
  const result = { type, value, truncated };
  // Keep a hard wire bound even for unusual key escaping/marker overhead.
  if (size(result) > 32 * 1024) { value = { $type: "truncated", reason: "byte-limit" }; truncated = true; }
  return { type, value, truncated };
}
