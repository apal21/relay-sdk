import type { FeedbackContext, JSONValue } from "./types";

/** Reject non-JSON values rather than silently changing caller data during serialization. */
export function copyContext(context: FeedbackContext): FeedbackContext {
  const seen = new Set<object>();
  const copy = (value: unknown, depth: number): JSONValue => {
    if (depth > 32) throw new TypeError("Feedback context is too deeply nested.");
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value !== "object" || value === null || seen.has(value)) {
      throw new TypeError("Feedback context must contain only finite JSON values without cycles.");
    }
    seen.add(value);
    let result: JSONValue;
    if (Array.isArray(value)) {
      result = Array.from({ length: value.length }, (_, index) => copy(value[index], depth + 1));
    } else {
      if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
        throw new TypeError("Feedback context must contain only plain JSON objects.");
      }
      result = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item, depth + 1)]));
    }
    seen.delete(value);
    return result;
  };
  if (!context || Array.isArray(context) || typeof context !== "object") {
    throw new TypeError("Feedback context must be a JSON object.");
  }
  return copy(context, 0) as FeedbackContext;
}
