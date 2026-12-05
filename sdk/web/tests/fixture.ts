import { createRelayClient } from "../src/index";
import { createRelayClient as createReactNativeRelayClient } from "../../react-native/src/browser.mts";
import { createReplayRecorder } from "../src/replay";
import type { RelayOptions } from "../src/types";

export interface BrowserFixture {
  client: ReturnType<typeof createRelayClient>;
  createClient(relayId: string, options?: Partial<RelayOptions>): ReturnType<typeof createRelayClient>;
  createReactNativeClient(relayId: string): ReturnType<typeof createReactNativeRelayClient>;
  createReplayRecorder: typeof createReplayRecorder;
}
declare global { interface Window { fixture: BrowserFixture } }
const parameters = new URLSearchParams(location.search);
const createClient = (relayId: string, options: Partial<RelayOptions> = {}) => createRelayClient({
  appId: "com.example.browser-fixture", appVersion: "1.0.0", appBuild: "test", context: { release: "fixture" },
  baseUrl: parameters.get("baseUrl") ?? location.origin, teamId: "browser-fixture", relayId, publishableKey: "pk_browser_fixture", privateSelectors: [":scope .fixture-private"],
  ...options,
});
const client = createClient(parameters.get("relayId") ?? "contact");
const createReactNativeClient = (relayId: string) => createReactNativeRelayClient({
  teamId: "browser-fixture", relayId, publishableKey: "pk_browser_fixture",
  baseUrl: parameters.get("baseUrl") ?? location.origin,
});
window.fixture = { client, createClient, createReactNativeClient, createReplayRecorder };
document.querySelector<HTMLButtonElement>("#send")!.addEventListener("click", () => { void client.send({ message: "Hello" }); });
