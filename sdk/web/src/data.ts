import type { DiagnosticData, JSONValue } from "./types";
import { snapshotPayload, utf8ByteSize } from "./payload";

const maxBytes = 64 * 1024;
const maxNodes = 10_000;
class DataLimitError extends TypeError {}
const invalid = () => new TypeError("Relay data must contain only finite JSON values without cycles or accessors.");
const tooLarge = () => new DataLimitError("Relay data exceeds 64 KiB or its depth/node limit.");

export function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  if (prototype === null || prototype === Object.prototype) return true;
  const constructor = Object.getOwnPropertyDescriptor(prototype, "constructor")?.value;
  return Object.getPrototypeOf(prototype) === null && typeof constructor === "function" &&
    Function.prototype.toString.call(constructor) === Function.prototype.toString.call(Object);
}

function copyJSON(input: unknown): JSONValue {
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
    if (!array && !isPlainObject(value)) reject();
    active.add(value);
    try {
      const length = array ? Object.getOwnPropertyDescriptor(value, "length")!.value as number : 0;
      if (array && length > maxNodes - nodes) reject(true);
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

function entries(input: unknown): FormDataIterator<[string, FormDataEntryValue]> | undefined {
  if (typeof FormData === "undefined") return undefined;
  try { return FormData.prototype.entries.call(input as FormData); } catch { return undefined; }
}

/** Use native metadata getters; never read file contents or caller-owned accessors. */
function binary(input: unknown): { blob: Blob; size: number; type: string; name: string } | undefined {
  if (typeof Blob === "undefined") return undefined;
  try {
    const size = Object.getOwnPropertyDescriptor(Blob.prototype, "size")!.get!.call(input) as number;
    const type = Object.getOwnPropertyDescriptor(Blob.prototype, "type")!.get!.call(input) as string;
    let name = "blob";
    if (typeof File !== "undefined") {
      try { name = Object.getOwnPropertyDescriptor(File.prototype, "name")!.get!.call(input) as string; } catch { /* A plain Blob has no filename. */ }
    }
    return { blob: input as Blob, size, type, name };
  } catch { return undefined; }
}

function multipart(fields: Iterable<[string, string | Blob]>): { data: FormData; fileSizes: number[] } {
  const result = new FormData();
  const fileSizes: number[] = [];
  let count = 0; let textBytes = 0;
  for (const [name, value] of fields) {
    if (++count > 1000) throw new TypeError("Relay forms support at most 1,000 fields.");
    if (name.length > 128 || utf8ByteSize(name) > 128 || /[\r\n\0]/.test(name) || name.startsWith("_relay_")) throw new TypeError("Relay field names must fit 128 UTF-8 bytes and cannot contain CR, LF, NUL or the reserved _relay_ prefix.");
    const text = typeof value === "string" ? value : "";
    if (text.length > maxBytes) throw tooLarge();
    textBytes += utf8ByteSize(name) + utf8ByteSize(text);
    if (textBytes > maxBytes) throw tooLarge();
    if (typeof value === "string") result.append(name, value);
    else {
      const file = binary(value);
      if (!file) throw new TypeError("Relay form files must be File or Blob values.");
      if (file.name.length > 255 || utf8ByteSize(file.name) > 255 || /[\r\n\0]/.test(file.name) || file.type.length > 127 || utf8ByteSize(file.type) > 127) throw new TypeError("Relay filenames must fit 255 UTF-8 bytes without CR, LF or NUL; MIME types must fit 127 bytes.");
      fileSizes.push(file.size);
      result.append(name, file.blob, file.name);
    }
  }
  return { data: result, fileSizes };
}

/** Keep JSON exact; normalize unsupported values without executing getters or toJSON. */
export function prepareData(input: unknown): { kind: "data" | "diagnostic"; data: JSONValue | DiagnosticData | FormData; fileSizes?: number[] } {
  try { return { kind: "data", data: copyJSON(input) }; }
  catch (error) { if (error instanceof DataLimitError) throw error; }
  const fields = entries(input);
  if (fields) return { kind: "data", ...multipart(fields) };
  const file = binary(input);
  if (file) return { kind: "data", ...multipart([["file", file.blob]]) };
  return { kind: "diagnostic", data: snapshotPayload(input) };
}

export function cloneContext(input: unknown): Record<string, JSONValue> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Relay context must be a plain JSON object.");
  return copyJSON(input) as Record<string, JSONValue>;
}
