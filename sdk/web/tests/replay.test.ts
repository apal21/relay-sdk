// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReplayRecorder } from "../src/replay";
import { createReplayRecorderWithCapture, type ReplayCapture } from "../src/replay-engine";
import { captureReplayFrame } from "../src/capture";
import { muxMP4 } from "../src/replay-mp4";

vi.mock("../src/capture", () => ({ captureReplayFrame: vi.fn() }));
vi.mock("../src/replay-mp4", () => ({ validateAVC: vi.fn(() => 4), muxMP4: vi.fn(() => new Blob(["mp4"], { type: "video/mp4" })) }));
const capture = vi.mocked(captureReplayFrame), mux = vi.mocked(muxMP4);
const recorders: ReturnType<typeof createReplayRecorder>[] = [];
const scope = { baseUrl: "https://api.example.test", teamId: "team", relayId: "contact", appId: "app", publishableKey: "pk_test", privateSelectors: [], enabled: true };
const receipt = (submissionId = "event") => ({ id: "accepted", submissionId, receivedAt: "2026-12-01T00:00:00Z" });
const response = (body: unknown, ok = true) => ({ ok, text: async () => JSON.stringify(body) }) as Response;
const close = vi.fn();
const copied = vi.fn();
let encodedBytes: number;
let encode: (frame: unknown, options: unknown) => void;
let bodies: Record<string, unknown>[];
const recorder = (fps: number | "auto" = 1) => { const value = createReplayRecorder({ fps }); recorders.push(value); return value; };
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; };

beforeEach(() => {
  vi.useFakeTimers(); bodies = []; encodedBytes = 6; close.mockReset(); copied.mockReset(); mux.mockReset().mockImplementation(() => new Blob(["mp4"], { type: "video/mp4" }));
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  capture.mockReset().mockImplementation(async (_options, consume) => { consume({ width: 32, height: 32 } as HTMLCanvasElement); return true; });
  encode = vi.fn();
  vi.stubGlobal("VideoFrame", class { constructor(_canvas: unknown, readonly init: VideoFrameInit) {} close = close; });
  vi.stubGlobal("VideoEncoder", class {
    static isConfigSupported = vi.fn(async () => ({ supported: true }));
    encodeQueueSize = 0;
    constructor(readonly callbacks: VideoEncoderInit) {}
    configure = vi.fn(); close = vi.fn();
    encode(frame: { init: VideoFrameInit }, options: VideoEncoderEncodeOptions) {
      encode(frame, options);
      const data = new Uint8Array(encodedBytes); data.set([0, 0, 0, 2, options.keyFrame ? 0x65 : 0x41, 0x88]);
      this.callbacks.output({ timestamp: frame.init.timestamp!, type: options.keyFrame ? "key" : "delta", byteLength: data.length, copyTo(target: Uint8Array) { copied(); target.set(data); } } as unknown as EncodedVideoChunk,
        { decoderConfig: { codec: "avc1.42E01F", description: new Uint8Array([1, 66, 224, 31]).buffer } });
    }
  });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string)); return response({ id: "media", status: "ready" });
  }));
});
afterEach(async () => { recorders.splice(0).forEach(value => value.destroy()); await vi.advanceTimersByTimeAsync(0); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("optional local video recorder", () => {
  it("accepts an external pixel source without invoking DOM capture", async () => {
    const source = vi.fn<ReplayCapture>(async (options, consume) => {
      expect(options.maxEdge).toBe(720);
      consume({ width: 32, height: 32 } as HTMLCanvasElement);
      return true;
    });
    const value = createReplayRecorderWithCapture({ fps: 1 }, source); recorders.push(value);
    const attachment = value.attach(scope); await vi.advanceTimersByTimeAsync(100);
    const pending = value.preview(); await vi.advanceTimersByTimeAsync(0);
    const clip = await pending;
    expect("video" in clip).toBe(true); expect(source).toHaveBeenCalled(); expect(capture).not.toHaveBeenCalled();
    clip.release();
    for (let index = 0; index < 4; index++) attachment.freeze(String(index), false, true);
    const disposed = vi.fn(); attachment.freeze("extra", false, true, undefined, disposed);
    expect(disposed).toHaveBeenCalledOnce();
  });
  it("never shares pixels across separate external capture sources", async () => {
    const first = createReplayRecorderWithCapture({ fps: 1 }, capture); recorders.push(first);
    first.attach(scope); await vi.advanceTimersByTimeAsync(100);
    const source = vi.fn<ReplayCapture>(capture.getMockImplementation()!);
    const second = createReplayRecorderWithCapture({ fps: 1 }, source); recorders.push(second);
    second.attach(scope);
    expect(second.currentFPS).toBeUndefined();
    const pending = second.preview(); await vi.advanceTimersByTimeAsync(0);
    expect(await pending).toMatchObject({ omitted: "recorder-active" }); expect(source).not.toHaveBeenCalled();
    first.destroy(); second.clear(); await vi.advanceTimersByTimeAsync(100);
    expect(source).toHaveBeenCalled(); expect(second.currentFPS).toBe(1);
  });
  it("an external invocation cutoff cannot retain frames captured afterward", async () => {
    let timestamps: number[] = [], endTimestamp = 0;
    mux.mockImplementationOnce(movie => {
      timestamps = movie.samples.map(sample => sample.timestamp); endTimestamp = movie.endTimestamp;
      return new Blob(["mp4"], { type: "video/mp4" });
    });
    const value = createReplayRecorderWithCapture({ fps: 1 }, capture); recorders.push(value);
    const attachment = value.attach(scope);
    await vi.advanceTimersByTimeAsync(3_000);
    const disposed = vi.fn();
    attachment.freeze("earlier", false, true, Date.now() - 1_500, disposed).accepted(receipt("earlier"));
    await vi.advanceTimersByTimeAsync(0);
    expect(timestamps).toEqual([0, 1_000_000]);
    expect(endTimestamp).toBe(1_500_000);
    expect(bodies[0]!.video).toMatchObject({ durationMs: 1_500, startedBeforeEventMs: 1_500, endedBeforeEventMs: 0 });
    expect(disposed).toHaveBeenCalledOnce();
  });
  it("expires delayed external freezes at the original occurrence deadline even when timers are suspended", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("Synthetic upload failure"));
    const value = createReplayRecorderWithCapture({ fps: 1 }, capture); recorders.push(value);
    const attachment = value.attach(scope); await vi.advanceTimersByTimeAsync(6_100);
    const disposed = vi.fn(), lease = attachment.freeze("earlier", false, true, Date.now() - 5_000, disposed);
    lease.accepted(receipt("earlier")); await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledOnce(); expect(mux).toHaveBeenCalledOnce();
    vi.setSystemTime(Date.now() + 55_001);
    lease.accepted(receipt("earlier")); await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledOnce(); expect(disposed).toHaveBeenCalledOnce();
  });
  it("excludes a capture that completed after the external invocation", async () => {
    let finish!: () => void, timestamps: number[] = [];
    capture.mockImplementationOnce(capture.getMockImplementation()!).mockImplementationOnce((_options, consume) => new Promise(resolve => {
      finish = () => { consume({ width: 32, height: 32 } as HTMLCanvasElement); resolve(true); };
    }));
    mux.mockImplementationOnce(movie => { timestamps = movie.samples.map(sample => sample.timestamp); return new Blob(["mp4"], { type: "video/mp4" }); });
    const value = createReplayRecorderWithCapture({ fps: 1 }, capture); recorders.push(value);
    const attachment = value.attach(scope); await vi.advanceTimersByTimeAsync(1_500);
    finish(); await vi.advanceTimersByTimeAsync(0);
    attachment.freeze("earlier", false, true, Date.now() - 250).accepted(receipt("earlier"));
    await vi.advanceTimersByTimeAsync(0);
    expect(timestamps).toEqual([0]);
    expect(bodies[0]!.video).toMatchObject({ durationMs: 1_000, startedBeforeEventMs: 1_250, endedBeforeEventMs: 250 });
  });
  it("reads its chosen FPS without adding timers and follows adaptation, privacy, pause and destruction", async () => {
    const value = recorder("auto");
    expect(value.currentFPS).toBeUndefined();
    value.attach({ ...scope, enabled: false }); expect(value.currentFPS).toBeUndefined();
    const attachment = value.attach(scope); expect(value.currentFPS).toBe(1);
    await vi.advanceTimersByTimeAsync(9_000); expect(value.currentFPS).toBe(2);
    const timers = vi.getTimerCount(); void value.currentFPS; void value.currentFPS;
    expect(vi.getTimerCount()).toBe(timers);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    expect(value.currentFPS).toBeUndefined(); document.dispatchEvent(new Event("visibilitychange"));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    window.dispatchEvent(new Event("pageshow")); expect(value.currentFPS).toBe(1);
    attachment.detach(); expect(value.currentFPS).toBeUndefined();
    value.destroy(); expect(value.currentFPS).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(value, "currentFPS")?.set).toBeUndefined();
    const fixed = recorder(10); fixed.attach(scope); expect(fixed.currentFPS).toBe(10);
    fixed.destroy(); expect(fixed.currentFPS).toBeUndefined();
  });
  it("previews existing frames offline without creating an event or another capture", async () => {
    const value = recorder(); value.attach(scope); await vi.advanceTimersByTimeAsync(100);
    const count = capture.mock.calls.length, pending = value.preview();
    expect(mux).not.toHaveBeenCalled(); await vi.advanceTimersByTimeAsync(0);
    const preview = await pending;
    expect(preview).toMatchObject({ video: expect.any(Blob), width: 32, height: 32, durationMs: 100 });
    expect(capture).toHaveBeenCalledTimes(count); expect(fetch).not.toHaveBeenCalled(); expect(mux).toHaveBeenCalledOnce();
    expect(await value.preview()).toMatchObject({ omitted: "busy" });
    preview.release(); preview.release();
    const next = value.preview(); await vi.advanceTimersByTimeAsync(0); (await next).release();
    expect(mux).toHaveBeenCalledTimes(2); expect(fetch).not.toHaveBeenCalled();
  });
  it("cancels queued preview work on clear or destroy without an upload", async () => {
    const value = recorder(); value.attach(scope); await vi.advanceTimersByTimeAsync(100);
    const cleared = value.preview(); value.clear();
    await expect(cleared).resolves.toMatchObject({ omitted: "cancelled" }); await vi.advanceTimersByTimeAsync(100);
    const destroyed = value.preview(); value.destroy(); await expect(destroyed).resolves.toMatchObject({ omitted: "cancelled" });
    await vi.advanceTimersByTimeAsync(0); expect(mux).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
    expect(await value.preview()).toMatchObject({ omitted: "destroyed" });
  });
  it("expires a retained preview even when its timer was suspended", async () => {
    const value = recorder(); value.attach(scope); await vi.advanceTimersByTimeAsync(100);
    const first = value.preview(); await vi.advanceTimersByTimeAsync(0); const old = await first;
    vi.setSystemTime(Date.now() + 60_001);
    const next = value.preview(); await vi.advanceTimersByTimeAsync(0);
    const fresh = await next; expect(fresh).not.toHaveProperty("omitted", "busy");
    old.release(); fresh.release(); expect(fetch).not.toHaveBeenCalled();
  });
  it("counts local previews in the four-lease limit and contains mux failure", async () => {
    const value = recorder(); const attachment = value.attach(scope); await vi.advanceTimersByTimeAsync(100);
    const local = value.preview(); await vi.advanceTimersByTimeAsync(0); const preview = await local;
    const held = Array.from({ length: 3 }, (_, index) => attachment.freeze(String(index), false, true));
    attachment.freeze("full", false, true).accepted(receipt("full")); await vi.advanceTimersByTimeAsync(0); expect(fetch).not.toHaveBeenCalled();
    held.forEach(lease => lease.cancel()); preview.release();
    mux.mockImplementationOnce(() => { throw new Error("Synthetic mux failure"); });
    const failed = value.preview(); await vi.advanceTimersByTimeAsync(0); await expect(failed).resolves.toMatchObject({ omitted: "invalid-video" });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("uses the same worker as media delivery while freezing local history immediately", async () => {
    let finishUpload!: (response: Response) => void;
    const fetcher = vi.fn().mockResolvedValueOnce(response({ id: "media", status: "pending", upload: { url: "https://bucket.example.test", fields: {} } }))
      .mockImplementationOnce(() => new Promise<Response>(resolve => { finishUpload = resolve; }))
      .mockResolvedValueOnce(response({ id: "media", status: "ready" })); vi.stubGlobal("fetch", fetcher);
    const value = recorder(), attachment = value.attach(scope); await vi.advanceTimersByTimeAsync(100);
    attachment.freeze("event", false, true).accepted(receipt()); await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(100);
    const pending = value.preview(); let resolved = false; void pending.then(() => { resolved = true; });
    await vi.advanceTimersByTimeAsync(2_000); expect(resolved).toBe(false); expect(fetcher).toHaveBeenCalledTimes(2);
    finishUpload(response(undefined)); await vi.advanceTimersByTimeAsync(0);
    const preview = await pending; expect(preview).toHaveProperty("durationMs", 200); preview.release();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("does not let an old encoder probe erase a restarted capture's cancellation handle", async () => {
    const probe = deferred<VideoEncoderSupport>(), hanging = deferred<boolean>();
    vi.mocked(VideoEncoder.isConfigSupported).mockReturnValueOnce(probe.promise);
    let currentSignal: AbortSignal | undefined;
    capture.mockImplementationOnce(capture.getMockImplementation()!).mockImplementationOnce(options => { currentSignal = options.signal; return hanging.promise; });
    const value = recorder(); value.attach(scope);
    try {
      await vi.advanceTimersByTimeAsync(0);
      value.clear(); await vi.advanceTimersByTimeAsync(0);
      expect(currentSignal).toBeDefined(); expect(currentSignal!.aborted).toBe(false);
      probe.resolve({ supported: true, config: { codec: "avc1.42E01F", width: 32, height: 32 } }); await vi.advanceTimersByTimeAsync(0);
      expect(currentSignal!.aborted).toBe(false);
      value.destroy(); expect(currentSignal!.aborted).toBe(true);
    } finally { probe.resolve({ supported: false, config: { codec: "avc1.42E01F", width: 32, height: 32 } }); hanging.resolve(false); await vi.advanceTimersByTimeAsync(0); }
  });
  it("does not let an old frame's cleanup clear a newer pending frame", async () => {
    const old = deferred<VideoEncoderSupport>(), current = deferred<VideoEncoderSupport>();
    vi.mocked(VideoEncoder.isConfigSupported).mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const value = recorder(); value.attach(scope);
    try {
      await vi.advanceTimersByTimeAsync(0); value.clear(); await vi.advanceTimersByTimeAsync(0);
      old.resolve({ supported: true, config: { codec: "avc1.42E01F", width: 32, height: 32 } }); await vi.advanceTimersByTimeAsync(0);
      const closed = close.mock.calls.length; value.destroy(); expect(close.mock.calls.length).toBe(closed + 1);
    } finally {
      old.resolve({ supported: false, config: { codec: "avc1.42E01F", width: 32, height: 32 } }); current.resolve({ supported: false, config: { codec: "avc1.42E01F", width: 32, height: 32 } }); await vi.advanceTimersByTimeAsync(0);
    }
  });
  it("expires suspended leases before their delayed timer callback", async () => {
    const attachment = recorder().attach(scope); await vi.advanceTimersByTimeAsync(100);
    attachment.freeze("old", false, true);
    vi.setSystemTime(Date.now() + 60_001);
    attachment.freeze("old", true, true).accepted(receipt("old")); await vi.advanceTimersByTimeAsync(0);
    expect(bodies).toEqual([{ protocolVersion: 1, submissionId: "old", omitted: "retry-expired" }]);
    expect(mux).not.toHaveBeenCalled();
  });
  it("does not continue a suspended job after its wall-clock deadline", async () => {
    const fetcher = vi.fn(async () => {
      vi.setSystemTime(Date.now() + 30_001);
      return response({ id: "media", status: "pending", upload: { url: "https://bucket.example.test", fields: {} } });
    }); vi.stubGlobal("fetch", fetcher);
    const attachment = recorder().attach(scope); await vi.advanceTimersByTimeAsync(100);
    attachment.freeze("event", false, true).accepted(receipt()); await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("keeps an artifact when completion does not confirm its ready identity", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ id: "media", status: "pending", upload: { url: "https://bucket.example.test", fields: {} } }))
      .mockResolvedValueOnce(response({})).mockResolvedValueOnce(response({ id: "wrong", status: "ready" })).mockResolvedValueOnce(response({ id: "media", status: "ready" }));
    vi.stubGlobal("fetch", fetcher);
    const attachment = recorder().attach(scope); await vi.advanceTimersByTimeAsync(100);
    attachment.freeze("event", false, true).accepted(receipt()); await vi.advanceTimersByTimeAsync(0);
    attachment.freeze("event", true, true).accepted(receipt()); await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(4); expect(mux).toHaveBeenCalledOnce();
  });
  it("keeps MP4 muxing and delivery out of the main send path", async () => {
    const attachment = recorder().attach(scope); await vi.advanceTimersByTimeAsync(100);
    const lease = attachment.freeze("event", false, true); expect(mux).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
    lease.accepted(receipt()); expect(mux).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(mux).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalled();
    expect(bodies[0]).toEqual({ protocolVersion: 1, submissionId: "event", video: { mimeType: "video/mp4", byteSize: 3, width: 32, height: 32, durationMs: 100, startedBeforeEventMs: 100, endedBeforeEventMs: 0 } });
    expect(Object.keys(bodies[0]!).sort()).toEqual(["protocolVersion", "submissionId", "video"]);
  });
  it("retains the same frozen samples across a failed event's explicit retry", async () => {
    const attachment = recorder().attach(scope); await vi.advanceTimersByTimeAsync(100);
    attachment.freeze("event", false, true); await vi.advanceTimersByTimeAsync(2_000);
    const retry = attachment.freeze("event", true, true); retry.accepted(receipt()); retry.accepted(receipt()); await vi.advanceTimersByTimeAsync(0);
    expect(mux).toHaveBeenCalledOnce(); expect(bodies).toHaveLength(1); expect(mux.mock.calls[0]![0].endTimestamp).toBe(100_000);
  });
  it("expires unaccepted leases and never captures a new history for an old retry", async () => {
    const attachment = recorder().attach(scope); await vi.advanceTimersByTimeAsync(100);
    attachment.freeze("event", false, true); await vi.advanceTimersByTimeAsync(60_001);
    attachment.freeze("event", true, true).accepted(receipt()); await vi.advanceTimersByTimeAsync(0);
    expect(bodies).toEqual([{ protocolVersion: 1, submissionId: "event", omitted: "retry-expired" }]);
  });
  it("evicts whole old keyframe groups before freezing a ten-second clip", async () => {
    let captured: number[] = [];
    mux.mockImplementation(movie => { captured = movie.samples.map(sample => sample.timestamp); return new Blob(["mp4"], { type: "video/mp4" }); });
    const attachment = recorder().attach(scope); await vi.advanceTimersByTimeAsync(11_100);
    attachment.freeze("event", false, true).accepted(receipt()); await vi.advanceTimersByTimeAsync(0);
    expect(captured.length).toBeGreaterThan(1); expect(captured[0]).toBeGreaterThanOrEqual(1_100_000);
    expect((bodies[0]!.video as { durationMs: number }).durationMs).toBeLessThanOrEqual(10_000);
  });
  it("honors capture restrictions, unsupported browsers and invalid FPS without throwing", async () => {
    const value = createReplayRecorder({ fps: 0 as never }); recorders.push(value);
    const attachment = value.attach({ ...scope, enabled: false });
    expect(capture).not.toHaveBeenCalled(); attachment.freeze("event", false, false).accepted(receipt()); await vi.advanceTimersByTimeAsync(0);
    expect(bodies[0]).toMatchObject({ omitted: "disabled" });
    attachment.detach(); value.destroy(); vi.stubGlobal("VideoEncoder", undefined);
    const other = recorder().attach(scope); other.freeze("other", false, true).accepted(receipt("other")); await vi.advanceTimersByTimeAsync(0);
    expect(bodies[1]).toMatchObject({ omitted: "unsupported" });
  });
  it("shares only one backend, team and app and unions stricter private selectors", async () => {
    const value = recorder(); value.attach(scope); await vi.advanceTimersByTimeAsync(100);
    const second = value.attach({ ...scope, relayId: "other", privateSelectors: [".private"] }); await vi.advanceTimersByTimeAsync(100);
    expect(capture.mock.calls.at(-1)![0].privateSelectors).toEqual([".private"]);
    expect(() => value.attach({ ...scope, teamId: "another" })).toThrow(/share/);
    second.detach(); await vi.advanceTimersByTimeAsync(1_000); expect(capture.mock.calls.length).toBeGreaterThan(1);
  });
  it("permits one active recorder, resumes BFCache and clears foreground history on hiding", async () => {
    const first = recorder(); const attachment = first.attach(scope); await vi.advanceTimersByTimeAsync(100);
    const other = recorder().attach(scope); other.freeze("other", false, true).accepted(receipt("other")); await vi.advanceTimersByTimeAsync(0);
    expect(bodies[0]).toMatchObject({ omitted: "recorder-active" });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }); document.dispatchEvent(new Event("visibilitychange"));
    attachment.freeze("hidden", false, true).accepted(receipt("hidden")); await vi.advanceTimersByTimeAsync(0);
    expect(bodies[1]).toMatchObject({ omitted: "background" });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" }); window.dispatchEvent(new Event("pageshow")); await vi.advanceTimersByTimeAsync(100);
    attachment.freeze("resume", false, true).accepted(receipt("resume")); await vi.advanceTimersByTimeAsync(0); expect(mux).toHaveBeenCalled();
  });
  it("bounds frozen leases and releases them on cancel, clear and detach", async () => {
    const value = recorder(); const attachment = value.attach(scope); await vi.advanceTimersByTimeAsync(100);
    const leases = Array.from({ length: 4 }, (_, index) => attachment.freeze(String(index), false, true));
    attachment.freeze("busy", false, true).accepted(receipt("busy")); await vi.advanceTimersByTimeAsync(0); expect(fetch).not.toHaveBeenCalled();
    leases[0]!.cancel(); attachment.freeze("available", false, true).accepted(receipt("available")); await vi.advanceTimersByTimeAsync(0); expect(bodies).toHaveLength(1);
    value.clear(); attachment.detach(); await vi.advanceTimersByTimeAsync(0); expect(vi.getTimerCount()).toBe(0);
  });
  it("skips copying a frame when retained clips consume the byte budget and recovers after release", async () => {
    encodedBytes = 1024 * 1024;
    const attachment = recorder().attach(scope); await vi.advanceTimersByTimeAsync(100);
    const retained = Array.from({ length: 3 }, (_, index) => attachment.freeze(String(index), false, true));
    expect(copied).toHaveBeenCalledTimes(1);
    encodedBytes = 2 * 1024 * 1024 - 16_384;
    await vi.advanceTimersByTimeAsync(1_000); expect(copied).toHaveBeenCalledTimes(1);
    retained.forEach(lease => lease.cancel());
    await vi.advanceTimersByTimeAsync(1_000); expect(copied).toHaveBeenCalledTimes(2);
  });
  it("uses binary storage upload without the key and completes with an empty object", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ id: "media", status: "pending", upload: { url: "https://bucket.example.test/", fields: { key: "clip" } } }))
      .mockResolvedValueOnce(response(undefined)).mockResolvedValueOnce(response({ id: "media", status: "ready" })); vi.stubGlobal("fetch", fetcher);
    const attachment = recorder().attach(scope); await vi.advanceTimersByTimeAsync(100);
    attachment.freeze("event", false, true).accepted(receipt()); await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(3); expect(fetcher.mock.calls[1]![1].headers).toBeUndefined();
    expect((fetcher.mock.calls[1]![1].body as FormData).get("file")).toMatchObject({ type: "video/mp4", size: 3 });
    expect(fetcher.mock.calls[2]![0]).toBe("https://api.example.test/v1/sdk/teams/team/relays/contact/replays/media/complete");
    expect(JSON.parse(fetcher.mock.calls[2]![1].body)).toEqual({});
  });
  it("retains failed media without an automatic retry or an extra omission request", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ id: "media", status: "pending", upload: { url: "https://bucket.example.test", fields: {} } }))
      .mockResolvedValueOnce(response({}, false)).mockResolvedValueOnce(response({ id: "media", status: "ready" })); vi.stubGlobal("fetch", fetcher);
    const attachment = recorder().attach(scope); await vi.advanceTimersByTimeAsync(100);
    const lease = attachment.freeze("event", false, true); expect(() => lease.accepted(receipt())).not.toThrow(); await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(2);
    attachment.freeze("event", true, true).accepted(receipt()); await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(3); expect(mux).toHaveBeenCalledOnce();
    expect(JSON.parse(fetcher.mock.calls[2]![1].body)).toHaveProperty("video");
  });
  it("serializes media jobs and cancels an active job when its owner detaches", async () => {
    let uploadSignal: AbortSignal | undefined;
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      if (url.startsWith("https://bucket")) {
        uploadSignal = init.signal as AbortSignal;
        return new Promise<Response>((_resolve, reject) => uploadSignal!.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
      }
      return response({ id: "media", status: "pending", upload: { url: "https://bucket.example.test", fields: {} } });
    }); vi.stubGlobal("fetch", fetcher);
    const attachment = recorder().attach(scope); await vi.advanceTimersByTimeAsync(100);
    attachment.freeze("first", false, true).accepted(receipt("first")); attachment.freeze("second", false, true).accepted(receipt("second"));
    await vi.advanceTimersByTimeAsync(0); expect(fetcher).toHaveBeenCalledTimes(2);
    attachment.detach(); await vi.advanceTimersByTimeAsync(0); expect(uploadSignal?.aborted).toBe(true); expect(vi.getTimerCount()).toBe(0);
  });
});
