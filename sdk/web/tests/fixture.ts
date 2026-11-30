import { createRelayClient } from "../src/index";

export interface BrowserFixture {
  client: ReturnType<typeof createRelayClient>;
  createClient(relayId: string): ReturnType<typeof createRelayClient>;
}
declare global { interface Window { fixture: BrowserFixture } }
const parameters = new URLSearchParams(location.search);
const createClient = (relayId: string) => createRelayClient({
  appId: "com.example.browser-fixture", appVersion: "1.0.0", appBuild: "test", context: { release: "fixture" },
  baseUrl: parameters.get("baseUrl") ?? location.origin, teamId: "browser-fixture", relayId, publishableKey: "pk_browser_fixture", privateSelectors: [":scope .fixture-private"],
});
const client = createClient(parameters.get("relayId") ?? "contact");
window.fixture = { client, createClient };
document.querySelector<HTMLButtonElement>("#send")!.addEventListener("click", () => { void client.send({ message: "Hello" }); });
