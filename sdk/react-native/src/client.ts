import type { FeedbackAPI, FeedbackConfiguration, FeedbackContext, FeedbackOpenOptions, FeedbackOpenResult, FeedbackReport, JSONValue, SubmissionHandler } from './types';
import { createDelivery, ScreenshotTooLargeError } from './delivery';

export type SubmitRequest = { attemptId: string; reportJson: string; screenshotUri: string };
type Subscription = { remove(): void };
export interface NativeBridge {
  initialize(configJson: string): Promise<void>;
  open(optionsJson: string): Promise<string>;
  close(): Promise<void>;
  replaceContext(contextJson: string): Promise<void>;
  clearContext(): Promise<void>;
  setScreenshotEnabled(enabled: boolean): Promise<void>;
  setShakeEnabled(enabled: boolean): Promise<void>;
  shutdown(): Promise<void>;
  completeSubmit(attemptId: string, success: boolean, errorMessage: string): Promise<void>;
  onSubmitRequested(listener: (request: SubmitRequest) => void): Subscription;
  onSubmitCancelled(listener: (event: { attemptId: string }) => void): Subscription;
}

function serialize(value: unknown): string {
  const seen = new Set<object>();
  function snapshot(item: unknown, depth: number): JSONValue {
    if (depth > 20) throw new TypeError('Feedback context exceeds 20 levels.');
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (typeof item !== 'object') throw new TypeError('Feedback context must contain JSON values.');
    if (seen.has(item)) throw new TypeError('Feedback context must not contain cycles.');
    seen.add(item);
    if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) {
      throw new TypeError('Feedback context must contain plain objects.');
    }
    let copy: JSONValue;
    if (Array.isArray(item)) copy = Array.from(item, entry => snapshot(entry, depth + 1));
    else {
      const object: Record<string, JSONValue> = Object.create(null);
      for (const key of Object.keys(item)) object[key] = snapshot((item as Record<string, unknown>)[key], depth + 1);
      copy = object;
    }
    seen.delete(item);
    return copy;
  }
  const json = JSON.stringify(snapshot(value, 0));
  let bytes = 0;
  for (const character of json) {
    const code = character.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  if (bytes > 64 * 1024) throw new TypeError('Feedback context exceeds 64 KiB.');
  return json;
}

function contextJson(context: FeedbackContext): string {
  if (!context || Array.isArray(context) || typeof context !== 'object') throw new TypeError('Feedback context must be an object.');
  return serialize(context);
}

/** Separated from the RN import so the acknowledgement protocol can be tested. */
export function createFeedbackClient(native: NativeBridge | null): FeedbackAPI {
  let handler: SubmissionHandler | undefined;
  let subscriptions: Subscription[] = [];
  let generation = 0;
  let initialized = false;
  let lifecycle = Promise.resolve();
  let transitions = 0;
  const attempts = new Map<string, AbortController>();

  const bridge = (): NativeBridge => {
    if (!native) throw new Error('FeedbackSDK native module is unavailable. Rebuild the native app; Expo Go is unsupported.');
    return native;
  };
  const ready = (): NativeBridge => {
    if (!initialized || transitions) throw new Error('Call and await Feedback.initialize before using the SDK.');
    return bridge();
  };
  function cancelAll() {
    for (const controller of attempts.values()) controller.abort();
    attempts.clear();
  }
  function removeListeners() {
    for (const subscription of subscriptions) subscription.remove();
    subscriptions = [];
  }
  function enqueue(action: () => Promise<void>): Promise<void> {
    transitions++;
    const operation = lifecycle.then(action).finally(() => { transitions--; });
    // Publish the gate before cancellation hooks or native code can reenter the API.
    lifecycle = operation.catch(() => {});
    return operation;
  }
  async function submit(request: SubmitRequest, session: number) {
    if (session !== generation || attempts.has(request.attemptId)) return;
    const activeHandler = handler;
    if (!activeHandler) return;
    const controller = new AbortController();
    attempts.set(request.attemptId, controller);
    let success = false;
    let errorMessage = '';
    try {
      const report = JSON.parse(request.reportJson) as FeedbackReport;
      if (report.screenshot && request.screenshotUri) {
        report.screenshot = { ...report.screenshot, uri: request.screenshotUri };
      } else {
        delete report.screenshot;
      }
      const result = activeHandler(report, { signal: controller.signal });
      if (!result || typeof result.then !== 'function') throw new TypeError('onSubmit must return a Promise.');
      await result;
      success = true;
    } catch (error) {
      // Only this fixed SDK message may cross the bridge; host errors remain private.
      if (error instanceof ScreenshotTooLargeError) errorMessage = error.message;
    }
    if (controller.signal.aborted || session !== generation || attempts.get(request.attemptId) !== controller) return;
    // Native invalidation can race completion; never leave an unhandled rejection.
    try { await bridge().completeSubmit(request.attemptId, success, errorMessage); } catch { /* Native teardown owns cancellation. */ }
    finally { if (attempts.get(request.attemptId) === controller) attempts.delete(request.attemptId); }
  }

  return {
    async initialize(configuration: FeedbackConfiguration) {
      if (!configuration || (configuration.onSubmit !== undefined) === (configuration.delivery !== undefined)) throw new TypeError('Exactly one of onSubmit or delivery is required.');
      if (configuration.onSubmit !== undefined && typeof configuration.onSubmit !== 'function') throw new TypeError('An asynchronous onSubmit handler is required.');
      const nextHandler = configuration.delivery !== undefined ? createDelivery(configuration.delivery) : configuration.onSubmit!;
      const config: Record<string, unknown> = {};
      for (const key of ['appId', 'appVersion', 'appBuild'] as const) {
        const value = configuration[key];
        if (value !== undefined) {
          if (typeof value !== 'string') throw new TypeError(`${key} must be a string.`);
          config[key] = value;
        }
      }
      for (const key of ['screenshotEnabled', 'shakeEnabled'] as const) {
        const value = configuration[key];
        if (value !== undefined) {
          if (typeof value !== 'boolean') throw new TypeError(`${key} must be a boolean.`);
          config[key] = value;
        }
      }
      const context = configuration.context;
      if (context !== undefined) config.context = JSON.parse(contextJson(context));
      const configJson = JSON.stringify(config);
      const module = bridge();
      return enqueue(async () => {
        if (initialized) throw new Error('Feedback is already initialized. Call shutdown before initializing again.');
        handler = nextHandler;
        const session = ++generation;
        try {
          subscriptions.push(module.onSubmitRequested(request => { void submit(request, session); }));
          subscriptions.push(module.onSubmitCancelled(({ attemptId }) => {
            if (session !== generation) return;
            attempts.get(attemptId)?.abort();
            attempts.delete(attemptId);
          }));
          await module.initialize(configJson);
          initialized = true;
        } catch (error) {
          generation++;
          cancelAll();
          removeListeners();
          handler = undefined;
          throw error;
        }
      });
    },
    async open(options: FeedbackOpenOptions = {}): Promise<FeedbackOpenResult> {
      const config: Record<string, unknown> = {};
      const context = options.context;
      if (context !== undefined) config.context = JSON.parse(contextJson(context));
      const screenshotEnabled = options.screenshotEnabled;
      if (screenshotEnabled !== undefined) {
        if (typeof screenshotEnabled !== 'boolean') throw new TypeError('screenshotEnabled must be a boolean.');
        config.screenshotEnabled = screenshotEnabled;
      }
      const result = await ready().open(JSON.stringify(config));
      if (result !== 'presented' && result !== 'alreadyOpen') throw new Error(`Unexpected FeedbackSDK presentation result: ${result}`);
      return result;
    },
    async close() { await ready().close(); },
    async replaceContext(context) { await ready().replaceContext(contextJson(context)); },
    async clearContext() { await ready().clearContext(); },
    async setScreenshotEnabled(enabled) {
      if (typeof enabled !== 'boolean') throw new TypeError('enabled must be a boolean.');
      await ready().setScreenshotEnabled(enabled);
    },
    async setShakeEnabled(enabled) {
      if (typeof enabled !== 'boolean') throw new TypeError('enabled must be a boolean.');
      await ready().setShakeEnabled(enabled);
    },
    async shutdown() {
      return enqueue(async () => {
        if (!initialized) return;
        initialized = false;
        generation++;
        cancelAll();
        try { await bridge().shutdown(); }
        finally { removeListeners(); handler = undefined; }
      });
    },
  };
}
