import { createReplayRecorderWithCapture, type ReplayCapture, type ReplayEngine, type ReplayPreview } from "../../web/src/replay-engine";
import type { RelayReplayLease } from "../../web/src/types";

type Pixels = { bytes: Uint8Array; width: number; height: number };
type Capture = (maxEdge: number, deadlineMs: number) => Promise<Pixels | null>;
type Attachment = ReturnType<ReplayEngine["attach"]>;
interface Held {
  recorderId: string; attachmentId?: string; key?: string; lease?: RelayReplayLease; allowed?: boolean;
  pending?: Promise<ReplayPreview>; clip?: ReplayPreview; url?: string; expiresAt: number; timer: ReturnType<typeof setTimeout>;
}
const backends = new Set<{ reset(): void }>();
const text = (args: Record<string, unknown>, key: string): string => {
  const value = args[key]; if (typeof value !== "string" || !value) throw new TypeError(`Missing ${key}.`); return value;
};
const missing = () => ({ omitted: "cancelled", byteSize: 0, width: 0, height: 0, durationMs: 0, startedBeforeEventMs: 0, endedBeforeEventMs: 0 });

/** Flutter supplies painted RGBA; capture, transport and media policy stay canonical. */
export function create(capture: Capture) {
  let next = 0;
  const recorders = new Map<string, ReplayEngine>();
  const attachments = new Map<string, { recorderId: string; value: Attachment }>();
  const held = new Map<string, Held>(), bySubmission = new Map<string, string>();
  const forget = (id: string) => {
    const entry = held.get(id); if (!entry) return;
    held.delete(id); clearTimeout(entry.timer);
    if (entry.key && bySubmission.get(entry.key) === id) bySubmission.delete(entry.key);
    if (entry.url) URL.revokeObjectURL(entry.url);
    delete entry.url; delete entry.clip;
  };
  const release = (id: string) => {
    const entry = held.get(id); if (!entry) return;
    try { entry.lease?.cancel(); entry.clip?.release(); } catch {}
    forget(id);
  };
  const reset = () => {
    for (const id of [...held.keys()]) release(id);
    for (const recorder of recorders.values()) recorder.destroy();
    held.clear(); bySubmission.clear(); attachments.clear(); recorders.clear(); backends.delete(api);
  };
  const pixels: ReplayCapture = async (options, consume) => {
    if (options.signal.aborted) return false;
    const frame = await capture(options.maxEdge ?? 720, Date.now() + 5_000);
    if (options.signal.aborted || !frame) return false;
    if (!(frame.bytes instanceof Uint8Array) || !(frame.bytes.buffer instanceof ArrayBuffer) || !Number.isSafeInteger(frame.width) || !Number.isSafeInteger(frame.height) ||
        frame.width < 1 || frame.height < 1 || frame.width > 721 || frame.height > 721 || frame.bytes.length !== frame.width * frame.height * 4) return false;
    const canvas = document.createElement("canvas"); canvas.width = frame.width; canvas.height = frame.height;
    try {
      const context = canvas.getContext("2d"); if (!context) return false;
      context.putImageData(new ImageData(new Uint8ClampedArray(frame.bytes.buffer, frame.bytes.byteOffset, frame.bytes.length), frame.width, frame.height), 0, 0);
      consume(canvas); return true;
    } finally { canvas.width = canvas.height = 0; }
  };
  const api = {
    reset,
    async invoke(method: string, args: Record<string, unknown>): Promise<unknown> {
      switch (method) {
        case "reset": for (const backend of [...backends]) backend.reset(); return null;
        case "create": {
          backends.add(api);
          const id = `r${++next}`;
          recorders.set(id, createReplayRecorderWithCapture(typeof args.fps === "number" ? { fps: args.fps } : {}, pixels));
          return id;
        }
        case "attach": {
          const recorderId = text(args, "recorderId"), recorder = recorders.get(recorderId);
          if (!recorder) throw new Error("Recorder is unavailable.");
          const value = recorder.attach({ baseUrl: text(args, "baseUrl"), teamId: text(args, "teamId"), relayId: text(args, "relayId"),
            publishableKey: text(args, "publishableKey"), appId: text(args, "appId"), enabled: args.enabled === true, privateSelectors: [] });
          const id = `a${++next}`; attachments.set(id, { recorderId, value }); return id;
        }
        case "freeze": {
          const attachmentId = text(args, "attachmentId"), owner = attachments.get(attachmentId);
          if (!owner) return "";
          const submissionId = text(args, "submissionId"), key = JSON.stringify([attachmentId, submissionId]);
          let previous = bySubmission.get(key), old = previous ? held.get(previous) : undefined;
          if (old && (Date.now() >= old.expiresAt || old.allowed && args.allowed !== true)) {
            release(previous!); previous = undefined; old = undefined;
          }
          const id = old ? previous! : `l${++next}`, age = typeof args.invokedAtEpochMs === "number" ? Math.max(0, Date.now() - args.invokedAtEpochMs) : 0;
          const expiresAt = old?.expiresAt ?? Date.now() + Math.max(0, 60_000 - age);
          let disposed = false;
          const lease = owner.value.freeze(submissionId, args.isRetry === true, args.allowed === true,
            typeof args.invokedAtEpochMs === "number" ? args.invokedAtEpochMs : undefined, () => { disposed = true; forget(id); });
          if (disposed) return "";
          if (old) clearTimeout(old.timer);
          held.set(id, { recorderId: owner.recorderId, attachmentId, key, lease, allowed: args.allowed === true, expiresAt, timer: setTimeout(() => release(id), Math.max(0, expiresAt - Date.now())) });
          bySubmission.set(key, id); return id;
        }
        case "accepted": {
          const entry = held.get(text(args, "leaseId"));
          if (entry?.lease && args.receipt && typeof args.receipt === "object") entry.lease.accepted(args.receipt as Parameters<RelayReplayLease["accepted"]>[0]);
          return null;
        }
        case "preview": {
          const recorderId = text(args, "recorderId"), recorder = recorders.get(recorderId); if (!recorder) return "";
          const id = `p${++next}`;
          const entry: Held = { recorderId, ...(typeof args.attachmentId === "string" ? { attachmentId: args.attachmentId } : {}), expiresAt: Date.now() + 60_000, timer: setTimeout(() => release(id), 60_000) };
          entry.pending = recorder.preview().then(clip => {
            if (!held.has(id)) { clip.release(); return { omitted: "cancelled", release() {} }; }
            entry.clip = clip; return clip;
          });
          held.set(id, entry); return id;
        }
        case "materialize": {
          const id = text(args, "leaseId"), entry = held.get(id); if (!entry?.pending) return missing();
          const clip = await entry.pending; if (!held.has(id)) return missing();
          if (!("video" in clip)) return { ...missing(), omitted: clip.omitted };
          entry.url ??= URL.createObjectURL(clip.video);
          return { uri: entry.url, mimeType: "video/mp4", byteSize: clip.video.size, width: clip.width, height: clip.height,
            durationMs: clip.durationMs, startedBeforeEventMs: clip.startedBeforeEventMs, endedBeforeEventMs: clip.endedBeforeEventMs };
        }
        case "getCurrentFPS": return recorders.get(text(args, "recorderId"))?.currentFPS ?? null;
        case "release": release(text(args, "leaseId")); return null;
        case "detach": {
          const id = text(args, "attachmentId"), owner = attachments.get(id);
          for (const [leaseId, entry] of held) if (entry.attachmentId === id) release(leaseId);
          owner?.value.detach(); attachments.delete(id); return null;
        }
        case "clear": case "destroy": {
          const id = text(args, "recorderId");
          for (const [leaseId, entry] of held) if (entry.recorderId === id) release(leaseId);
          if (method === "clear") recorders.get(id)?.clear();
          else {
            recorders.get(id)?.destroy(); recorders.delete(id);
            for (const [ownerId, owner] of attachments) if (owner.recorderId === id) attachments.delete(ownerId);
            if (!recorders.size) backends.delete(api);
          }
          return null;
        }
        default: throw new TypeError(`Unknown replay method: ${method}.`);
      }
    },
  };
  return api;
}
