// @vitest-environment node
import { expect, it, vi } from "vitest";

it("imports the package without browser globals", async () => {
  expect(typeof window).toBe("undefined");
  const sdk = await import("../src/index");
  expect(typeof sdk.createFeedback).toBe("function");
  const client = sdk.createFeedback({ appId: "example.ssr", onSubmit: async () => {}, screenshot: false });
  await expect(client.open()).rejects.toThrow(/browser/);
  await expect(client.invoke(new Error("SSR"))).rejects.toThrow(/browser/);
  client.destroy();
});

it("does not start a configuration request during server rendering", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch");
  const { createFeedback } = await import("../src/index");
  const client = createFeedback({ appId: "example.ssr", delivery: { baseUrl: "https://api.example.test", projectId: "project", triggerId: "form", publishableKey: "pk_example" } });
  try {
    await expect(client.open()).rejects.toThrow(/browser/);
    await expect(client.invoke("SSR")).rejects.toThrow(/browser/);
    expect(fetcher).not.toHaveBeenCalled();
  } finally { client.destroy(); fetcher.mockRestore(); }
});
