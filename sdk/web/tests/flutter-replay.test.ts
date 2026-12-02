import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { create } from "../../flutter-replay/tool/replay_web";
import { createReplayRecorderWithCapture, type ReplayCapture } from "../src/replay-engine";

vi.mock("../src/replay-engine", () => ({ createReplayRecorderWithCapture: vi.fn() }));
const factory = vi.mocked(createReplayRecorderWithCapture);
const scope = { baseUrl: "https://relay.test", teamId: "team", relayId: "relay", appId: "app", publishableKey: "pk", enabled: true };
const receipt = { id: "event", submissionId: "submission", receivedAt: "2026-12-01T00:00:00Z" };
const engines: ReturnType<typeof fakeEngine>[] = [];

function fakeEngine() {
  const leases = new Map<string, { accepted: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn>; dispose(): void }>();
  const freeze = vi.fn((id: string, _retry: boolean, _allowed: boolean, _time?: number, dispose?: () => void) => {
    let lease = leases.get(id);
    if (!lease) {
      lease = { accepted: vi.fn(), cancel: vi.fn(() => { if (leases.get(id) === lease) leases.delete(id); }),
        dispose: () => { if (leases.get(id) === lease) leases.delete(id); dispose?.(); } };
      leases.set(id, lease);
    }
    return lease;
  });
  return { currentFPS: 1, leases, freeze, attach: vi.fn(() => ({ freeze, detach: vi.fn() })),
    preview: vi.fn(), clear: vi.fn(), destroy: vi.fn() };
}
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; };
const clip = () => ({ video: new Blob(["mp4"], { type: "video/mp4" }), width: 32, height: 32,
  durationMs: 100, startedBeforeEventMs: 150, endedBeforeEventMs: 50, release: vi.fn() });
const setup = async (capture: Parameters<typeof create>[0] = async () => null) => {
  const backend = create(capture);
  const recorderId = await backend.invoke("create", { fps: 1 }) as string;
  const attachmentId = await backend.invoke("attach", { recorderId, ...scope }) as string;
  return { backend, recorderId, attachmentId, engine: engines[engines.length - 1]! };
};

beforeEach(() => {
  vi.useFakeTimers(); engines.length = 0;
  factory.mockReset().mockImplementation(() => { const engine = fakeEngine(); engines.push(engine); return engine as never; });
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:relay-preview"), revokeObjectURL: vi.fn() });
});
afterEach(async () => {
  await create(async () => null).invoke("reset", {});
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

it("feeds straight RGBA directly into a temporary canvas and rejects invalid frames", async () => {
  const bytes = new Uint8Array(32 * 32 * 4), frame = { bytes, width: 32, height: 32 };
  const capture = vi.fn(async () => frame), { backend } = await setup(capture);
  const consume = vi.fn(), putImageData = vi.fn(), canvas = { width: 0, height: 0, getContext: () => ({ putImageData }) };
  vi.spyOn(document, "createElement").mockReturnValue(canvas as never);
  const image = vi.fn(); vi.stubGlobal("ImageData", class { constructor(view: Uint8ClampedArray, width: number, height: number) { image(view, width, height); } });
  const source = factory.mock.calls[0]![1] as ReplayCapture, controller = new AbortController();
  expect(await source({ maxEdge: 720, signal: controller.signal, privateSelectors: [] }, consume)).toBe(true);
  expect(capture).toHaveBeenCalledWith(720, Date.now() + 5_000);
  expect(image.mock.calls[0]![0].buffer).toBe(bytes.buffer);
  expect(consume).toHaveBeenCalledWith(canvas); expect(putImageData).toHaveBeenCalledOnce();
  expect(canvas.width).toBe(0); expect(canvas.height).toBe(0);
  capture.mockResolvedValueOnce({ ...frame, bytes: new Uint8Array(1) });
  expect(await source({ signal: controller.signal, privateSelectors: [] }, consume)).toBe(false);
  controller.abort(); expect(await source({ signal: controller.signal, privateSelectors: [] }, consume)).toBe(false);
  expect(consume).toHaveBeenCalledOnce(); await backend.invoke("reset", {});
});

it("never exposes pixels whose asynchronous capture was cancelled", async () => {
  const pending = deferred<null>(), { backend } = await setup(vi.fn(() => pending.promise));
  const source = factory.mock.calls[0]![1] as ReplayCapture, controller = new AbortController(), consume = vi.fn();
  const result = source({ signal: controller.signal, privateSelectors: [] }, consume);
  controller.abort(); pending.resolve(null);
  expect(await result).toBe(false); expect(consume).not.toHaveBeenCalled(); await backend.invoke("reset", {});
});

it("reuses frozen history for retries without allowing old disposal to erase a stricter lease", async () => {
  const { backend, engine, attachmentId } = await setup();
  const args = { attachmentId, submissionId: "submission", isRetry: false, allowed: true, invokedAtEpochMs: Date.now() };
  const pending = backend.invoke("freeze", args);
  expect(engine.freeze).toHaveBeenCalledOnce();
  const first = await pending, original = engine.leases.get("submission")!;
  expect(await backend.invoke("freeze", { ...args, isRetry: true })).toBe(first);
  const stricter = await backend.invoke("freeze", { ...args, isRetry: true, allowed: false });
  expect(stricter).not.toBe(first); expect(original.cancel).toHaveBeenCalledOnce();
  original.dispose();
  await backend.invoke("accepted", { leaseId: stricter, receipt });
  const replacement = engine.leases.get("submission")!;
  expect(replacement.accepted).toHaveBeenCalledWith(receipt);
  replacement.dispose();
  const retry = await backend.invoke("freeze", { ...args, isRetry: true });
  expect(retry).not.toBe(stricter); expect(engine.freeze.mock.calls.at(-1)![1]).toBe(true);
});

it("expires retry history relative to the original occurrence", async () => {
  const { backend, engine, attachmentId } = await setup();
  await backend.invoke("freeze", { attachmentId, submissionId: "submission", allowed: true, invokedAtEpochMs: Date.now() - 10_000 });
  const original = engine.leases.get("submission")!;
  await vi.advanceTimersByTimeAsync(40_000);
  await backend.invoke("freeze", { attachmentId, submissionId: "submission", isRetry: true, allowed: true, invokedAtEpochMs: Date.now() - 50_000 });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(original.cancel).toHaveBeenCalledOnce();
});

it("exports previews offline, shares their URL and revokes it on owner detach", async () => {
  const { backend, engine, recorderId, attachmentId } = await setup(), movie = clip();
  engine.preview.mockResolvedValue(movie);
  const leaseId = await backend.invoke("preview", { recorderId, attachmentId });
  const value = await backend.invoke("materialize", { leaseId });
  expect(value).toEqual({ uri: "blob:relay-preview", mimeType: "video/mp4", byteSize: 3, width: 32, height: 32,
    durationMs: 100, startedBeforeEventMs: 150, endedBeforeEventMs: 50 });
  expect(await backend.invoke("materialize", { leaseId })).toEqual(value); expect(URL.createObjectURL).toHaveBeenCalledOnce();
  await backend.invoke("detach", { attachmentId });
  expect(movie.release).toHaveBeenCalledOnce(); expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:relay-preview");
  expect(await backend.invoke("materialize", { leaseId })).toMatchObject({ omitted: "cancelled" });
});

it("releases a late preview and resets recorders from a previous Dart runtime", async () => {
  const { backend, engine, recorderId, attachmentId } = await setup(), pending = deferred<ReturnType<typeof clip>>();
  engine.preview.mockReturnValue(pending.promise);
  const leaseId = await backend.invoke("preview", { recorderId, attachmentId });
  await create(async () => null).invoke("reset", {});
  const movie = clip(); pending.resolve(movie); await Promise.resolve();
  expect(movie.release).toHaveBeenCalledOnce(); expect(engine.destroy).toHaveBeenCalledOnce();
  expect(await backend.invoke("materialize", { leaseId })).toMatchObject({ omitted: "cancelled" });
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});
