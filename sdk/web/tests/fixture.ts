import { createFeedback, type FeedbackReport } from "../src/index";

export interface BrowserFixture {
  client: ReturnType<typeof createFeedback>;
  reports: FeedbackReport[];
  mode: "success" | "failure" | "pending";
  cancellations: number;
  open(screenshot?: boolean): Promise<void>;
}
declare global { interface Window { fixture: BrowserFixture } }

const state: Omit<BrowserFixture, "client" | "open"> = {
  reports: [], mode: "success", cancellations: 0,
};
const client = createFeedback({
  appId: "com.example.browser-fixture",
  appVersion: "1.0.0",
  appBuild: "test",
  context: { release: "fixture" },
  privateSelectors: [":scope .fixture-private"],
  onSubmit: async (report, { signal }) => {
    state.reports.push(report);
    if (state.mode === "failure") throw new Error("Deliberate local failure");
    if (state.mode === "pending") {
      await new Promise<void>((_resolve, reject) => {
        const cancel = () => { state.cancellations++; reject(new DOMException("Canceled", "AbortError")); };
        if (signal.aborted) cancel();
        else signal.addEventListener("abort", cancel, { once: true });
      });
    }
  },
});
window.fixture = Object.assign(state, {
  client,
  open: (screenshot?: boolean) => client.open(screenshot === undefined ? undefined : { screenshot }),
});
document.querySelector<HTMLButtonElement>("#open")!.addEventListener("click", () => { void client.open(); });
