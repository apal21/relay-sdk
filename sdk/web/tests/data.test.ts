// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { cloneContext, prepareData } from "../src/data";
import type { DiagnosticData, JSONValue } from "../src/types";

describe("automatic submission data", () => {
  it("copies JSON exactly without coercion, trimming, redaction or shared references", () => {
    const input = { text: "  hello  ", count: 0, active: false, empty: null, nested: [{ token: "explicit value" }] };
    const output = prepareData(input); input.nested[0]!.token = "changed";
    expect(output).toEqual({ kind: "data", data: { text: "  hello  ", count: 0, active: false, empty: null, nested: [{ token: "explicit value" }] } });
    for (const value of ["", 42, false, null]) expect(prepareData(value)).toEqual({ kind: "data", data: value });
    expect(prepareData({ type: "error", value: "ordinary data", truncated: false }).kind).toBe("data");
    const shared = { value: 1 }; const copied = prepareData({ first: shared, second: shared }).data as Record<string, JSONValue>;
    expect(copied.first).toEqual(copied.second); expect(copied.first).not.toBe(copied.second);
  });
  it("preserves plain JSON and context from another same-origin window", () => {
    const frame = document.createElement("iframe"); document.body.append(frame);
    try {
      const realm = frame.contentWindow as Window & typeof globalThis;
      const input = realm.JSON.parse('{"secret":"explicit value","nested":{"count":0}}');
      expect(Object.getPrototypeOf(input)).not.toBe(Object.prototype);
      expect(prepareData(input)).toEqual({ kind: "data", data: { secret: "explicit value", nested: { count: 0 } } });
      expect(cloneContext(input)).toEqual({ secret: "explicit value", nested: { count: 0 } });
      const Custom = realm.Function("return class Custom { constructor() { this.value = 42; } }")();
      expect(prepareData(new Custom()).kind).toBe("diagnostic");
    } finally { frame.remove(); }
  });

  it("normalizes errors, circular objects and custom instances automatically", () => {
    const error = prepareData(new Error("Failed", { cause: new Error("Offline") }));
    expect(error).toMatchObject({ kind: "diagnostic", data: { type: "error", value: { message: "Failed", cause: { message: "Offline" } }, truncated: false } });
    const cyclic: Record<string, unknown> = { value: 42 }; cyclic.self = cyclic;
    expect(prepareData(cyclic)).toMatchObject({ kind: "diagnostic", data: { value: { value: 42, self: { $ref: "#" } } } });
    class Custom { value = 42; }
    expect(prepareData(new Custom())).toMatchObject({ kind: "diagnostic", data: { value: { $type: "Custom", value: 42 } } });
  });

  it.each([undefined, NaN, Infinity, -Infinity, 1n, Symbol("x"), () => {}, new Date(), new Map(), new Set(), new Uint8Array(2)])("normalizes unsupported JSON values: %s", input => {
    expect(prepareData(input).kind).toBe("diagnostic");
    expect(prepareData({ nested: input }).kind).toBe("diagnostic");
  });

  it("never executes ordinary getters, toJSON functions or custom array iterators", () => {
    let calls = 0;
    const accessor = { get value() { calls++; return 1; } };
    const hidden = Object.defineProperty({}, "hidden", { get() { calls++; return 1; } });
    const converter = { toJSON() { calls++; return "changed"; } };
    const iterator = [1]; iterator[Symbol.iterator] = function* () { calls++; yield 99; return undefined; };
    const arrayAccessor = Object.defineProperty([1], "0", { get() { calls++; return 1; } });
    for (const value of [accessor, hidden, converter, iterator, arrayAccessor, new Array(2), Object.assign([1], { extra: true }), { [Symbol("field")]: 1 }]) {
      expect(prepareData(value).kind).toBe("diagnostic");
    }
    expect(calls).toBe(0);
    expect((prepareData(accessor).data as DiagnosticData).value).toEqual({ value: { $type: "accessor" } });
  });

  it("copies prototype-looking keys safely", () => {
    const input = JSON.parse('{"__proto__":{"polluted":true},"constructor":"value","toString":false}');
    const output = prepareData(input).data as Record<string, unknown>;
    expect(Object.getPrototypeOf(output)).toBeNull(); expect(Object.hasOwn(output, "__proto__")).toBe(true);
    expect(output.constructor).toBe("value"); expect(JSON.parse(JSON.stringify(output))).toEqual(input);
    expect(Object.prototype).not.toHaveProperty("polluted");
  });

  it("hard-fails JSON size, depth and node limits instead of falling back to truncated diagnostics", () => {
    expect(prepareData("x".repeat(65_534))).toMatchObject({ kind: "data" });
    for (const value of ["x".repeat(65_535), "😀".repeat(16_384), "\n".repeat(32_768), { ["a".repeat(65_530)]: "x" }, Array(10_000).fill(0)]) {
      expect(() => prepareData(value)).toThrow(/64 KiB|limit/);
    }
    expect(() => prepareData({ a: "x".repeat(65_528) })).not.toThrow();
    let nested: unknown = null; for (let depth = 0; depth < 34; depth++) nested = [nested];
    expect(() => prepareData(nested)).toThrow(/limit/);
    expect(() => prepareData({ huge: "x".repeat(65_536), unsupported: undefined })).toThrow(/64 KiB/);
    expect(prepareData({ unsupported: undefined, huge: "x".repeat(65_536) }).kind).toBe("diagnostic");
  });

  it("handles unreadable proxies through bounded diagnostic fallback", () => {
    const proxy = Proxy.revocable({}, {}); proxy.revoke();
    expect(prepareData(proxy.proxy)).toMatchObject({ kind: "diagnostic", data: { value: { $type: "unavailable" } } });
  });
});

describe("multipart snapshots", () => {
  const fields = (value: unknown) => Array.from(FormData.prototype.entries.call(prepareData(value).data as FormData));

  it("preserves entry order, repeated names, empty strings and original values", () => {
    const input = new FormData(); input.append("tag", "first"); input.append("count", "42"); input.append("tag", "second"); input.append("empty", ""); input.append("__proto__", "safe");
    const prepared = prepareData(input); input.append("later", "not included");
    expect(prepared.kind).toBe("data"); expect(prepared.data).toBeInstanceOf(FormData); expect(prepared.data).not.toBe(input);
    expect(prepared.fileSizes).toEqual([]);
    expect(Array.from((prepared.data as FormData).entries())).toEqual([["tag", "first"], ["count", "42"], ["tag", "second"], ["empty", ""], ["__proto__", "safe"]]);
    expect(fields(new FormData())).toEqual([]);
  });

  it("preserves file name, type and size without reading binary contents or custom accessors", () => {
    const input = new FormData(); const file = new File(["binary"], "image.png", { type: "image/png" });
    let reads = 0;
    Object.defineProperty(file, "name", { get() { reads++; throw new Error("Must not read own getter"); } });
    file.arrayBuffer = () => { reads++; throw new Error("Must not read bytes"); };
    file.text = () => { reads++; throw new Error("Must not read bytes"); };
    input.append("attachment", file); input.entries = () => { throw new Error("Custom iterator must not run"); };
    const prepared = prepareData(input); const saved = Array.from((prepared.data as FormData).entries())[0]![1] as File;
    expect(prepared.fileSizes).toEqual([6]);
    expect(saved.name).toBe("image.png"); expect(saved.type).toBe("image/png"); expect(saved.size).toBe(6); expect(reads).toBe(0);
  });

  it("wraps direct Files and Blobs in the file field", () => {
    const file = fields(new File(["x"], "original.txt", { type: "text/plain" }))[0]!;
    expect(file[0]).toBe("file"); expect((file[1] as File).name).toBe("original.txt"); expect((file[1] as File).type).toBe("text/plain");
    const blob = fields(new Blob(["x"], { type: "image/png" }))[0]!;
    expect(blob[0]).toBe("file"); expect((blob[1] as File).name).toBe("blob"); expect((blob[1] as File).type).toBe("image/png");
  });

  it("snapshots file sizes for backend limits without local file-count or byte caps", () => {
    const input = new FormData(); for (let index = 0; index < 11; index++) input.append("files", new Blob(["x"]), `${index}.txt`);
    const prepared = prepareData(input); expect(prepared.fileSizes).toEqual(Array(11).fill(1));
    input.append("later", new Blob(["xx"])); expect(prepared.fileSizes).toHaveLength(11);
    expect(prepareData(new Blob([new Uint8Array(3 * 1024 * 1024 + 1)]))).toMatchObject({ kind: "data", fileSizes: [3 * 1024 * 1024 + 1] });
    expect(prepareData({ value: "JSON" })).not.toHaveProperty("fileSizes");
    expect(prepareData(new Error("diagnostic"))).not.toHaveProperty("fileSizes");
  });

  it("bounds textual form data, repeated names and entry counts", () => {
    const input = new FormData(); input.append("a", "x".repeat(65_535)); expect(() => prepareData(input)).not.toThrow();
    input.append("a", ""); expect(() => prepareData(input)).toThrow(/64 KiB/);
    const many = new FormData(); for (let index = 0; index < 1000; index++) many.append("a", "");
    expect(() => prepareData(many)).not.toThrow(); many.append("a", ""); expect(() => prepareData(many)).toThrow(/1,000/);
  });

  it("counts raw UTF-8 text and every part name, including file fields", () => {
    const escaped = new FormData(); escaped.append("a", "\n".repeat(65_535)); expect(() => prepareData(escaped)).not.toThrow();
    const unicode = new FormData(); unicode.append("a", "😀".repeat(16_383) + "abc"); expect(() => prepareData(unicode)).not.toThrow();
    unicode.append("a", ""); expect(() => prepareData(unicode)).toThrow(/64 KiB/);
    const binary = new FormData(); binary.append("f".repeat(128), new Blob([])); binary.append("a", "x".repeat(65_407));
    expect(() => prepareData(binary)).not.toThrow(); binary.append("b", new Blob([])); expect(() => prepareData(binary)).toThrow(/64 KiB/);
  });

  it.each(["_relay_key", "_relay_metadata", "line\rname", "line\nname", "nul\0name", "x".repeat(129), "😀".repeat(33)])("rejects reserved, unsafe or oversized field names: %s", name => {
    const input = new FormData(); input.append(name, "value"); expect(() => prepareData(input)).toThrow(/field names/);
  });

  it.each(["line\rname", "line\nname", "nul\0name", "x".repeat(256), "😀".repeat(64)])("rejects unsafe or oversized filenames: %s", name => {
    expect(() => prepareData(new File(["x"], name))).toThrow(/filenames/);
  });

  it("rejects oversized MIME headers while preserving normal empty MIME types", () => {
    expect(() => prepareData(new Blob(["x"], { type: "a".repeat(128) }))).toThrow(/MIME/);
    expect((fields(new Blob(["x"]))[0]![1] as File).type).toBe("");
  });
});

describe("strict context", () => {
  it("retains strict JSON validation and never uses diagnostic fallback", () => {
    expect(cloneContext({ user: { id: "123" } })).toEqual({ user: { id: "123" } });
    const cycle: Record<string, unknown> = {}; cycle.self = cycle;
    for (const value of [null, [], false, "text", new FormData(), new Error("failure"), { missing: undefined }, cycle, { huge: "x".repeat(65_536) }]) expect(() => cloneContext(value)).toThrow(TypeError);
    let reads = 0; expect(() => cloneContext({ get value() { reads++; return 42; } })).toThrow(TypeError); expect(reads).toBe(0);
  });
});
