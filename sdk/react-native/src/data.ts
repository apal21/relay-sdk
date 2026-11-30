import type { JSONValue } from "./types";
import { snapshotPayload, utf8ByteSize } from "./payload";

const maxBytes = 64 * 1024;
const maxNodes = 10_000;
const invalid = () => new TypeError("Relay data must contain only finite JSON values without cycles or accessors.");
class DataLimitError extends TypeError {}
const tooLarge = () => new DataLimitError("Relay data exceeds 64 KiB or its depth/node limit.");

export interface NativeFile { uri: string; name: string; type: string }
export type FormPart = [string, string | NativeFile];
export interface PreparedData { kind: "data" | "diagnostic"; data?: JSONValue; parts?: FormPart[] }

export function cloneData(input: unknown): JSONValue {
  const active = new Set<object>();
  let bytes = 0;
  let nodes = 0;
  let rejection: TypeError | undefined;
  function reject(limit = false): never { rejection = limit ? tooLarge() : invalid(); throw rejection; }
  const add = (count: number) => { bytes += count; if (bytes > maxBytes) reject(true); };
  const textSize = (value: string) => {
    if (value.length > maxBytes) reject(true);
    return utf8ByteSize(JSON.stringify(value));
  };
  const copy = (value: unknown, depth: number): JSONValue => {
    if (++nodes > maxNodes || depth > 32) reject(true);
    if (value === null || typeof value === "boolean") { add(value === null ? 4 : value ? 4 : 5); return value; }
    if (typeof value === "string") { add(textSize(value)); return value; }
    if (typeof value === "number" && Number.isFinite(value)) { add(JSON.stringify(value).length); return value; }
    if (!value || typeof value !== "object" || active.has(value)) reject();
    const array = Array.isArray(value);
    if (!array && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) reject();
    const length = array ? Object.getOwnPropertyDescriptor(value, "length")!.value as number : 0;
    if (array && length > maxNodes - nodes) reject(true);
    active.add(value);
    try {
      const keys = Reflect.ownKeys(value);
      if (keys.length > maxNodes + 1) reject(true);
      add(2);
      if (array) {
        if (keys.length !== length + 1) reject();
        for (const key of keys) if (key !== "length" && (typeof key !== "string" || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= length)) reject();
        const result: JSONValue[] = [];
        for (let index = 0; index < length; index++) {
          const entry = Object.getOwnPropertyDescriptor(value, String(index));
          if (!entry || !("value" in entry)) reject();
          if (index) add(1);
          result.push(copy(entry.value, depth + 1));
        }
        return result;
      }
      const result: Record<string, JSONValue> = Object.create(null);
      let count = 0;
      for (const key of keys) {
        if (typeof key !== "string") reject();
        const entry = Object.getOwnPropertyDescriptor(value, key);
        if (!entry || !("value" in entry)) reject();
        if (!entry.enumerable) continue;
        add(textSize(key) + 1 + (count++ ? 1 : 0));
        result[key] = copy(entry.value, depth + 1);
      }
      return result;
    } finally { active.delete(value); }
  };
  try { return copy(input, 0); }
  catch { throw rejection ?? invalid(); }
}

function partSize(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new TypeError("Relay multipart text and names must use well-formed Unicode.");
      bytes += 4;
    } else {
      if (unit >= 0xdc00 && unit <= 0xdfff) throw new TypeError("Relay multipart text and names must use well-formed Unicode.");
      bytes += unit <= 0x7f ? 1 : unit <= 0x7ff ? 2 : 3;
    }
  }
  return bytes;
}

/** RN's public getParts() supplies URI metadata, never file bytes. */
function formParts(input: unknown): FormPart[] | undefined {
  if (typeof FormData === "undefined") return undefined;
  try { if (!(input instanceof FormData)) return undefined; }
  catch { return undefined; } // Revoked/hostile proxies still receive bounded diagnostics.
  const prototype = FormData.prototype as unknown as { getParts(): unknown[] };
  if (typeof prototype.getParts !== "function") throw new TypeError("Relay requires React Native FormData for native files.");
  const source = prototype.getParts.call(input);
  if (!Array.isArray(source) || source.length > 1000) throw new TypeError("Relay forms support at most 1,000 fields.");
  const result: FormPart[] = [];
  let textBytes = 0;
  for (const value of source) {
    if (!value || typeof value !== "object") throw new TypeError("Invalid React Native FormData part.");
    const part = value as Record<string, unknown>;
    const name = part.fieldName;
    if (typeof name !== "string") throw new TypeError("Relay field names must be strings.");
    const nameBytes = partSize(name);
    if (nameBytes > 128 || /[\x00-\x1f\x7f"\\]/.test(name) || name.startsWith("_relay_")) throw new TypeError("Relay field names must fit 128 UTF-8 bytes without control characters, quotes, backslashes or the reserved _relay_ prefix.");
    textBytes += nameBytes;
    if (typeof part.string === "string" && !Object.hasOwn(part, "uri")) {
      textBytes += partSize(part.string);
      result.push([name, part.string]);
    } else {
      const uri = part.uri;
      const filename = part.name === undefined ? "attachment" : part.name;
      const type = part.type === undefined ? "application/octet-stream" : part.type;
      if (typeof uri !== "string" || !/^(file|content):\/\//.test(uri) || uri.length > 8192 || /[\r\n\0]/.test(uri)) throw new TypeError("Relay files require a local file:// URI, or a readable content:// URI on Android.");
      partSize(uri);
      if (typeof filename !== "string" || partSize(filename) > 255 || /[\r\n\0]/.test(filename) || typeof type !== "string" || !type || utf8ByteSize(type) > 127 || /[^\x20-\x7e]/.test(type)) throw new TypeError("Relay filenames must fit 255 UTF-8 bytes without CR, LF or NUL; MIME types must fit 127 printable ASCII bytes.");
      result.push([name, { uri, name: filename, type }]);
    }
    if (textBytes > maxBytes) throw new DataLimitError("Relay form names and text exceed 64 KiB.");
  }
  return result;
}

/** Preserve ordinary JSON and multipart files; safely describe other values. */
export function prepareData(input: unknown): PreparedData {
  const parts = formParts(input);
  if (parts) return { kind: "data", parts };
  try { return { kind: "data", data: cloneData(input) }; }
  catch (error) { if (error instanceof DataLimitError) throw error; }
  return { kind: "diagnostic", data: snapshotPayload(input) as unknown as JSONValue };
}

export function cloneContext(input: unknown): Record<string, JSONValue> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Relay context must be a plain JSON object.");
  return cloneData(input) as Record<string, JSONValue>;
}
