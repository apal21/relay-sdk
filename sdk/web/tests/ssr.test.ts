// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

it("constructs without appId or browser globals and gives replay the unknown identity", async () => {
  const { createRelayClient } = await import("../src/index");
  const attach = vi.fn(() => ({ freeze: vi.fn(), detach() {} }));
  const client = createRelayClient({
    teamId: "team", relayId: "contact", publishableKey: "pk_example",
    replay: { attach, clear() {}, destroy() {} },
  });
  expect(attach).toHaveBeenCalledWith(expect.objectContaining({ appId: "unknown" }));
  await expect(client.send({})).rejects.toMatchObject({ message: expect.stringContaining("browser") });
  client.destroy();
});

it("imports and constructs without browser globals, requests or UI exports", async () => {
  expect(typeof window).toBe("undefined"); expect(typeof document).toBe("undefined");
  const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher); const sdk = await import("../src/index");
  expect(Object.keys(sdk).sort()).toEqual(["RelaySendError", "createRelayClient"]);
  const client = sdk.createRelayClient({ appId: "example.ssr", teamId: "team", relayId: "contact", publishableKey: "pk_example" });
  expect(Object.keys(client).sort()).toEqual(["clearContext", "destroy", "send", "setContext"]);
  expect(fetcher).not.toHaveBeenCalled();
  await expect(client.send({ message: "SSR" })).rejects.toMatchObject({ message: expect.stringContaining("browser"), submissionId: expect.any(String) });
  await expect(client.send(new Error("SSR"))).rejects.toMatchObject({ message: expect.stringContaining("browser"), submissionId: expect.any(String) });
  expect(fetcher).not.toHaveBeenCalled(); client.destroy(); client.destroy();
  const { createReplayRecorder } = await import("../src/replay");
  const replay = createReplayRecorder(); replay.clear(); replay.destroy();
  expect(fetcher).not.toHaveBeenCalled();
});

it("keeps server-side validation and context changes local", async () => {
  const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher); const { createRelayClient } = await import("../src/index");
  expect(() => createRelayClient({ appId: "app", teamId: "", relayId: "contact", publishableKey: "pk_example" })).toThrow();
  const client = createRelayClient({ appId: "app", teamId: "team", relayId: "contact", publishableKey: "pk_example", context: { initial: true } });
  client.setContext({ replacement: { value: 1 } }); client.clearContext(); expect(fetcher).not.toHaveBeenCalled(); client.destroy();
  expect(() => client.setContext({ late: true })).toThrow(/destroy/);
  await expect(client.send({})).rejects.toMatchObject({ code: "destroyed" }); expect(fetcher).not.toHaveBeenCalled();
});
