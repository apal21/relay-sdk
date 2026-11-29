// @vitest-environment node
import { expect, it } from "vitest";

it("imports the package without browser globals", async () => {
  expect(typeof window).toBe("undefined");
  const sdk = await import("../src/index");
  expect(typeof sdk.createFeedback).toBe("function");
  const client = sdk.createFeedback({ appId: "example.ssr", onSubmit: async () => {}, screenshot: false });
  await expect(client.open()).rejects.toThrow(/browser/);
  client.destroy();
});
