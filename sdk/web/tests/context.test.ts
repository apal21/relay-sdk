import { describe, expect, it } from "vitest";
import { copyContext } from "../src/context";
import type { FeedbackContext } from "../src/types";

describe("detached JSON context", () => {
  it("copies nested objects and arrays without sharing caller-owned values", () => {
    const original = { account: { id: "123" }, flags: [true, null, 5] };
    const copy = copyContext(original);
    original.account.id = "changed"; original.flags.push(false);
    expect(copy).toEqual({ account: { id: "123" }, flags: [true, null, 5] });
  });

  it("accepts repeated references that are not cycles", () => {
    const value = { flag: true };
    expect(copyContext({ first: value, second: value })).toEqual({ first: { flag: true }, second: { flag: true } });
  });

  it("rejects cycles and non-JSON data instead of silently dropping it", () => {
    const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
    for (const value of [cyclic, { date: new Date() }, { missing: undefined }, { infinity: Infinity }, { notNumber: NaN }, { fn: () => {} }]) {
      expect(() => copyContext(value as FeedbackContext)).toThrow(TypeError);
    }
  });
});
