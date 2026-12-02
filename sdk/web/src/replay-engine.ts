import type { CaptureOptions } from "./capture";
import { httpURL, request } from "./delivery";
import { muxMP4, validateAVC, type ReplaySample } from "./replay-mp4";
import type { RelayReceipt, RelayReplayAttachment, RelayReplayLease, RelayReplayProvider } from "./types";

export interface ReplayRecorderOptions { fps?: "auto" | number }
export interface ReplayRecorder extends RelayReplayProvider {
  /** Current capture target, absent while recording is unavailable or paused. */
  readonly currentFPS: number | undefined;
  preview(): Promise<ReplayPreview>;
}
type Scope = Parameters<RelayReplayProvider["attach"]>[0];
export type ReplayCapture = (options: CaptureOptions, consume: (canvas: HTMLCanvasElement) => void) => Promise<boolean | undefined>;
export interface ReplayEngine extends ReplayRecorder {
  attach(scope: Scope): RelayReplayAttachment & { freeze(id: string, isRetry: boolean, allowed: boolean, invokedAtMs?: number, onDispose?: () => void): RelayReplayLease };
}
interface Movie { video: Blob; width: number; height: number; durationMs: number; startedBeforeEventMs: number; endedBeforeEventMs: number }
export type ReplayPreview = (Movie | { omitted: string }) & { release(): void };
interface FrozenMovie extends Omit<Movie, "video"> { samples: ReplaySample[]; description: Uint8Array; endTimestamp: number }
type Snapshot = Movie | FrozenMovie | { omitted: string };
interface Owner { scope: Scope; leases: Map<string, Lease>; detached: boolean }
interface Retained { snapshot: Snapshot; bytes: number; expiresAt: number; timer: ReturnType<typeof setTimeout>; cancelled: boolean; controller?: AbortController; onDispose?: () => void }
interface Lease extends Retained { owner: Owner; id: string; accepted: boolean }
interface PreviewLease extends Retained { resolve(value: ReplayPreview): void; resolved: boolean }
type Held = Lease | PreviewLease;
const RING_BYTES = 2 * 1024 * 1024, TOTAL_BYTES = 8 * 1024 * 1024;
let activeRecorder: object | undefined;

async function deliver(scope: Scope, id: string, snapshot: Movie | { omitted: string }, signal: AbortSignal, deadline: number): Promise<void> {
  const endpoint = `${scope.baseUrl}/v1/sdk/teams/${encodeURIComponent(scope.teamId)}/relays/${encodeURIComponent(scope.relayId)}/replays`;
  const check = () => { if (signal.aborted || Date.now() >= deadline) throw new Error("Replay expired."); };
  const post = async (url: string, body: unknown) => {
    check();
    const result = await request(url, { method: "POST", headers: { "X-Relay-Key": scope.publishableKey, "Content-Type": "application/json" }, body: JSON.stringify(body) }, signal);
    check(); return result;
  };
  const descriptor = "video" in snapshot ? {
    video: { mimeType: "video/mp4", byteSize: snapshot.video.size, width: snapshot.width, height: snapshot.height,
      durationMs: snapshot.durationMs, startedBeforeEventMs: snapshot.startedBeforeEventMs, endedBeforeEventMs: snapshot.endedBeforeEventMs },
  } : snapshot;
  const result = await post(endpoint, { protocolVersion: 1, submissionId: id, ...descriptor });
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid replay response.");
  const ticket = result as Record<string, unknown>;
  if (typeof ticket.id !== "string" || !ticket.id || ticket.id.length > 128 || ticket.id === "." || ticket.id === ".." || !["pending", "ready", "omitted", "failed", "expired"].includes(ticket.status as string)) throw new Error("Invalid replay response.");
  if (ticket.status !== "pending") return;
  const upload = ticket.upload as { url?: unknown; fields?: unknown } | undefined;
  if (!("video" in snapshot) || !upload || typeof upload.url !== "string" || !upload.fields || typeof upload.fields !== "object" || Array.isArray(upload.fields)) throw new Error("Invalid replay upload ticket.");
  const form = new FormData();
  for (const [name, value] of Object.entries(upload.fields)) {
    if (typeof value !== "string") throw new Error("Invalid replay upload field.");
    form.append(name, value);
  }
  form.append("file", snapshot.video, `${id}.mp4`);
  check();
  await request(httpURL(upload.url, false), { method: "POST", body: form }, signal, false);
  const completed = await post(`${endpoint}/${encodeURIComponent(ticket.id)}/complete`, {});
  if (!completed || typeof completed !== "object" || !("id" in completed) || completed.id !== ticket.id || !("status" in completed) || completed.status !== "ready") throw new Error("Invalid replay completion.");
}

/** Opt-in, foreground-only rolling video. Does not import or start during server rendering. */
export function createReplayRecorderWithCapture(options: ReplayRecorderOptions, captureFrame: ReplayCapture): ReplayEngine {
  let value: unknown;
  try { value = options?.fps; } catch {}
  const requested = typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 10 ? value : "auto";
  let fps: number = requested === "auto" ? 1 : requested;
  let destroyed = false, binding: string | undefined, generation = 0, codecGeneration = 0, running = false, healthy = 0;
  const token = {};
  let encoder: VideoEncoder | undefined, capture: AbortController | undefined;
  let pendingFrame: VideoFrame | undefined;
  let tickTimer: ReturnType<typeof setTimeout> | undefined;
  let samples: ReplaySample[] = [], ringBytes = 0, leaseBytes = 0, width = 0, height = 0;
  let description: Uint8Array | undefined, needKey = true, lastKey = -Infinity;
  let reason = "empty", controllerAt = 0, captureCost = 0;
  const owners = new Set<Owner>(), selectors = new Set<string>(), leases = new Set<Held>(), queue: Held[] = [];
  let worker: Promise<void> | undefined;
  let previewLease: PreviewLease | undefined;
  const clock = () => performance.now();
  const visible = () => typeof document !== "undefined" && document.visibilityState !== "hidden";
  const enabled = () => [...owners].some(owner => owner.scope.enabled && !owner.detached);
  const dropRing = () => { samples = []; ringBytes = 0; needKey = true; lastKey = -Infinity; };
  const evict = (now: number) => {
    const cutoff = now - 10_000_000;
    let first = samples.findIndex(sample => sample.key && sample.timestamp >= cutoff);
    if (first < 0) { dropRing(); return; }
    if (first) { samples = samples.slice(first); ringBytes = samples.reduce((sum, sample) => sum + sample.data.length, 0); }
    while (samples.length && (ringBytes > RING_BYTES - 16_384 || samples.length > 150 || ringBytes + leaseBytes > TOTAL_BYTES)) {
      first = samples.findIndex((sample, index) => index > 0 && sample.key);
      if (first < 0) { dropRing(); return; }
      samples = samples.slice(first); ringBytes = samples.reduce((sum, sample) => sum + sample.data.length, 0);
    }
  };
  const dispose = (lease: Held) => {
    if (!leases.delete(lease)) return;
    clearTimeout(lease.timer);
    if ("owner" in lease) { if (lease.owner.leases.get(lease.id) === lease) lease.owner.leases.delete(lease.id); }
    else if (previewLease === lease) previewLease = undefined;
    leaseBytes -= lease.bytes; lease.snapshot = { omitted: "cancelled" };
    const index = queue.indexOf(lease); if (index >= 0) queue.splice(index, 1);
    try { lease.onDispose?.(); } catch {}
  };
  const release = (lease: Held, reason = "cancelled") => {
    if (!leases.has(lease)) return;
    lease.cancelled = true; lease.controller?.abort();
    if ("owner" in lease) { if (lease.owner.leases.get(lease.id) === lease) lease.owner.leases.delete(lease.id); }
    else if (!lease.resolved) { lease.resolved = true; lease.resolve({ omitted: reason, release() {} }); }
    if (!lease.controller) dispose(lease);
  };
  const stop = (why: string) => {
    generation++; codecGeneration++; running = false; reason = why;
    if (activeRecorder === token) activeRecorder = undefined;
    if (tickTimer !== undefined) clearTimeout(tickTimer);
    capture?.abort(); capture = undefined;
    try { pendingFrame?.close(); } catch {} pendingFrame = undefined;
    try { encoder?.close(); } catch {}
    encoder = undefined; description = undefined; width = height = 0; dropRing();
    fps = requested === "auto" ? 1 : requested; healthy = 0; captureCost = 0;
  };
  const pump = () => {
    if (worker) return;
    worker = (async () => {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      while (queue.length && !destroyed) {
        const lease = queue.shift()!;
        if (!leases.has(lease) || lease.cancelled || ("owner" in lease && lease.owner.detached)) continue;
        if (Date.now() >= lease.expiresAt) { release(lease, "expired"); continue; }
        const controller = new AbortController(); lease.controller = controller;
        const deadline = Math.min(lease.expiresAt, Date.now() + 30_000);
        const timer = setTimeout(() => controller.abort(), Math.max(0, deadline - Date.now()));
        let delivered = false, retainedPreview = false;
        try {
          if ("samples" in lease.snapshot) {
            const frozen = lease.snapshot;
            let snapshot: Movie | { omitted: string };
            try {
              const video = muxMP4(frozen);
              snapshot = { video, width: frozen.width, height: frozen.height, durationMs: frozen.durationMs, startedBeforeEventMs: frozen.startedBeforeEventMs, endedBeforeEventMs: frozen.endedBeforeEventMs };
            } catch { snapshot = { omitted: "invalid-video" }; }
            frozen.samples.length = 0;
            const bytes = "video" in snapshot ? snapshot.video.size : 0;
            leaseBytes += bytes - lease.bytes; lease.bytes = bytes; lease.snapshot = snapshot;
          }
          if ("owner" in lease) {
            await deliver(lease.owner.scope, lease.id, lease.snapshot, controller.signal, deadline);
            delivered = true;
          } else {
            const valid = !lease.cancelled && !controller.signal.aborted && Date.now() < deadline;
            const snapshot = valid ? lease.snapshot : { omitted: "expired" };
            if (!lease.resolved) {
              lease.resolved = true; retainedPreview = "video" in snapshot;
              lease.resolve({ ...snapshot, release: () => release(lease) });
            }
          }
        } catch { /* Retain failed media for an explicit retry until its original expiry. */ }
        finally {
          clearTimeout(timer); delete lease.controller;
          if (delivered || lease.cancelled || destroyed || ("owner" in lease && lease.owner.detached)) dispose(lease);
          else if ("owner" in lease) lease.accepted = false;
          else if (!retainedPreview) { release(lease); }
        }
      }
    })().catch(() => {}).finally(() => { worker = undefined; if (queue.length && !destroyed) pump(); });
  };
  async function configure(w: number, h: number, version: number): Promise<boolean> {
    if (destroyed || !running || version !== generation) return false;
    if (encoder && width === w && height === h) return true;
    try { encoder?.close(); } catch {}
    encoder = undefined; description = undefined; dropRing(); width = w; height = h;
    const codecVersion = ++codecGeneration;
    const config: VideoEncoderConfig = { codec: "avc1.42E01F", width: w, height: h, bitrate: 500_000, framerate: requested === "auto" ? 5 : requested, latencyMode: "realtime", hardwareAcceleration: "prefer-hardware", avc: { format: "avc" } };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const support = await Promise.race([VideoEncoder.isConfigSupported(config), new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("Encoder unavailable")), 1_000); })]);
      if (destroyed || !running || version !== generation || codecVersion !== codecGeneration) return false;
      if (!support.supported) throw new Error("Encoder unsupported");
      encoder = new VideoEncoder({
        output(chunk, metadata) {
          if (!running || version !== generation || codecVersion !== codecGeneration) return;
          try {
            const source = metadata?.decoderConfig?.description;
            if (source) {
              const next = (ArrayBuffer.isView(source) ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : new Uint8Array(source)).slice();
              validateAVC(next, width, height);
              if (description && (description.length !== next.length || description.some((value, index) => value !== next[index]))) dropRing();
              description = next;
            }
            if (!description || (!samples.length && chunk.type !== "key") || !Number.isSafeInteger(chunk.timestamp)) return;
            if (samples.length && chunk.timestamp <= samples[samples.length - 1]!.timestamp) throw new Error("Invalid encoder order");
            if (chunk.byteLength > RING_BYTES - 16_384) { dropRing(); reason = "budget"; return; }
            if (ringBytes + chunk.byteLength > RING_BYTES - 16_384 || ringBytes + leaseBytes + chunk.byteLength > TOTAL_BYTES) {
              dropRing();
              if (chunk.type !== "key" || leaseBytes + chunk.byteLength > TOTAL_BYTES) { reason = "budget"; return; }
            }
            const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data);
            samples.push({ data, timestamp: chunk.timestamp, key: chunk.type === "key" }); ringBytes += data.length;
            reason = "empty"; evict(Math.round(clock() * 1_000));
          } catch { stop("invalid-video"); }
        },
        error() { if (version === generation && codecVersion === codecGeneration) stop("encoder-failed"); },
      });
      encoder.configure(config); return true;
    } catch { if (version === generation) stop("unsupported"); return false; }
    finally { if (timer !== undefined) clearTimeout(timer); }
  }
  async function tick(version: number): Promise<void> {
    if (!running || destroyed || version !== generation || !visible() || !enabled()) return;
    const started = clock();
    const controller = new AbortController(); capture = controller;
    let encoding: Promise<void> | undefined;
    try {
      const captured = await captureFrame({ signal: controller.signal, privateSelectors: [...selectors], maxEdge: 720 }, canvas => {
        if (!running || destroyed || version !== generation) return;
        const w = canvas.width - canvas.width % 2, h = canvas.height - canvas.height % 2;
        if (!w || !h) return;
        const timestamp = Math.round(clock() * 1_000);
        const frame = new VideoFrame(canvas, { timestamp, visibleRect: { x: 0, y: 0, width: w, height: h }, displayWidth: w, displayHeight: h });
        pendingFrame = frame;
        encoding = (async () => {
          try {
            if (!await configure(w, h, version) || version !== generation || !encoder || encoder.encodeQueueSize >= 2) return;
            const keyFrame = needKey || timestamp - lastKey >= 1_000_000;
            encoder.encode(frame, { keyFrame }); if (keyFrame) { needKey = false; lastKey = timestamp; }
          } finally { if (pendingFrame === frame) pendingFrame = undefined; try { frame.close(); } catch {} }
        })();
      });
      if (!captured && running && version === generation) reason = "capture-failed";
      await encoding;
      if (!running || destroyed || version !== generation) return;
      captureCost = captureCost ? captureCost * .75 + (clock() - started) * .25 : clock() - started;
      if (clock() - controllerAt >= 2_500) {
        if (requested === "auto") {
          if (captureCost * fps > 50) { fps = Math.max(1, fps - 1); healthy = 0; }
          else if (captureCost * (fps + 1) <= 50 && ++healthy >= 3) { fps = Math.min(5, fps + 1); healthy = 0; }
          else if (captureCost * (fps + 1) > 50) healthy = 0;
        }
        controllerAt = clock(); evict(Math.round(controllerAt * 1_000));
      }
    } catch { if (version === generation) reason = "capture-failed"; }
    finally {
      if (capture === controller) capture = undefined;
      if (running && version === generation && visible() && enabled()) tickTimer = setTimeout(() => { void tick(version).catch(() => { if (version === generation) stop("capture-failed"); }); }, Math.max(0, 1_000 / fps - (clock() - started)));
    }
  }
  const start = () => {
    if (running || destroyed || !visible() || !enabled()) return;
    if (activeRecorder && activeRecorder !== token) { reason = "recorder-active"; return; }
    if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined" || typeof VideoEncoder.isConfigSupported !== "function") { reason = "unsupported"; return; }
    const version = generation;
    try { activeRecorder = token; running = true; reason = "empty"; controllerAt = clock(); void tick(version).catch(() => { if (version === generation) stop("capture-failed"); }); }
    catch { stop("capture-failed"); }
  };
  const visibility = () => { if (!visible()) stop("background"); else start(); };
  const pagehide = () => stop("background");
  const clear = () => {
    stop("cleared");
    for (const lease of [...leases]) release(lease);
    start();
  };
  const freeze = (allowed: boolean, isRetry: boolean, invokedAtMs?: number): { snapshot: Snapshot; bytes: number } => {
    const now = Math.round(clock() * 1_000); evict(now);
    const event = typeof invokedAtMs === "number" && Number.isFinite(invokedAtMs)
      ? now - Math.round(Math.max(0, Date.now() - invokedAtMs) * 1_000) : now;
    const selected = event === now ? samples : samples.filter(sample => sample.timestamp <= event);
    const selectedBytes = selected === samples ? ringBytes : selected.reduce((sum, sample) => sum + sample.data.length, 0);
    let snapshot: Snapshot = { omitted: !allowed ? "disabled" : isRetry ? "retry-expired" : reason };
    if (allowed && !isRetry && visible() && description && selected.length) {
      try {
        const last = selected[selected.length - 1]!.timestamp;
        const end = Math.min(event, last + Math.round(1_000_000 / fps));
        const startedBeforeEventMs = Math.round((event - selected[0]!.timestamp) / 1_000), endedBeforeEventMs = Math.round((event - end) / 1_000);
        if (end <= last || startedBeforeEventMs <= endedBeforeEventMs) snapshot = { omitted: "empty" };
        else if (ringBytes + leaseBytes + 2 * selectedBytes + description.length + 16_384 > TOTAL_BYTES) snapshot = { omitted: "budget" };
        else snapshot = { width, height, description, samples: selected.slice(), endTimestamp: end, durationMs: startedBeforeEventMs - endedBeforeEventMs, startedBeforeEventMs, endedBeforeEventMs };
      } catch { snapshot = { omitted: "invalid-video" }; }
    }
    return { snapshot, bytes: "samples" in snapshot ? 2 * selectedBytes + snapshot.description.length + 16_384 : 0 };
  };
  return {
    get currentFPS() { return !destroyed && running && visible() && enabled() ? fps : undefined; },
    preview(): Promise<ReplayPreview> {
      const omitted = (reason: string): ReplayPreview => ({ omitted: reason, release() {} });
      if (destroyed) return Promise.resolve(omitted("destroyed"));
      if (typeof document === "undefined") return Promise.resolve(omitted("unsupported"));
      if (previewLease && Date.now() >= previewLease.expiresAt) release(previewLease, "expired");
      if (previewLease || leases.size >= 4) return Promise.resolve(omitted("busy"));
      try {
        const frozen = freeze(enabled(), false);
        return new Promise(resolve => {
          const lease: PreviewLease = { ...frozen, resolve, resolved: false, cancelled: false, expiresAt: Date.now() + 60_000, timer: setTimeout(() => release(lease, "expired"), 60_000) };
          previewLease = lease; leases.add(lease); leaseBytes += lease.bytes; queue.push(lease); pump();
        });
      } catch { return Promise.resolve(omitted("capture-failed")); }
    },
    attach(input): RelayReplayAttachment {
      if (destroyed) throw new Error("Replay recorder has been destroyed.");
      const scope = { ...input, baseUrl: httpURL(input.baseUrl, true), privateSelectors: [...input.privateSelectors] };
      const key = JSON.stringify([scope.baseUrl, scope.teamId, scope.appId]);
      if (binding !== undefined && binding !== key) throw new Error("A replay recorder can only share one backend, team and app.");
      binding = key;
      let stricter = false;
      for (const selector of scope.privateSelectors) if (!selectors.has(selector)) { selectors.add(selector); stricter = true; }
      const owner: Owner = { scope, leases: new Map(), detached: false }; owners.add(owner);
      if (typeof document !== "undefined") {
        if (owners.size === 1) { document.addEventListener("visibilitychange", visibility); window.addEventListener("pagehide", pagehide); window.addEventListener("pageshow", visibility); }
        if (stricter) { stop("privacy-changed"); for (const lease of [...leases]) release(lease); }
        start();
      }
      return {
        freeze(id, isRetry, allowed, invokedAtMs?: number, onDispose?: () => void): RelayReplayLease {
          let lease = owner.leases.get(id);
          if (lease && Date.now() >= lease.expiresAt) { release(lease); lease = undefined; }
          if (lease && !allowed && !("omitted" in lease.snapshot)) { release(lease); lease = undefined; }
          if (!lease) {
            if (destroyed || owner.detached || leases.size >= 4) {
              try { onDispose?.(); } catch {}
              return { accepted() {}, cancel() {} };
            }
            const frozen = freeze(allowed && scope.enabled, isRetry, invokedAtMs);
            const now = Date.now(), age = typeof invokedAtMs === "number" && Number.isFinite(invokedAtMs) ? Math.max(0, now - invokedAtMs) : 0;
            const lifetime = Math.max(0, 60_000 - age);
            lease = { owner, id, ...frozen, ...(onDispose ? { onDispose } : {}), expiresAt: now + lifetime, accepted: false, cancelled: false, timer: setTimeout(() => { if (lease) release(lease); }, lifetime) };
            owner.leases.set(id, lease); leases.add(lease); leaseBytes += lease.bytes;
          }
          const retained = lease;
          return {
            accepted(receipt) {
              if (Date.now() >= retained.expiresAt) { release(retained); return; }
              if (receipt.submissionId !== id || retained.accepted || !leases.has(retained) || owner.detached) return;
              retained.accepted = true; queue.push(retained); pump();
            },
            cancel() { release(retained); },
          };
        },
        detach() {
          if (owner.detached) return;
          owner.detached = true; owners.delete(owner); for (const lease of [...owner.leases.values()]) release(lease);
          if (!enabled()) stop("disabled");
          if (!owners.size && typeof document !== "undefined") { document.removeEventListener("visibilitychange", visibility); window.removeEventListener("pagehide", pagehide); window.removeEventListener("pageshow", visibility); }
        },
      };
    },
    clear,
    destroy() {
      if (destroyed) return;
      destroyed = true; stop("destroyed"); for (const lease of [...leases]) release(lease);
      owners.clear(); selectors.clear();
      if (typeof document !== "undefined") { document.removeEventListener("visibilitychange", visibility); window.removeEventListener("pagehide", pagehide); window.removeEventListener("pageshow", visibility); }
    },
  };
}
