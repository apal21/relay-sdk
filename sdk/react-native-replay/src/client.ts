import type { RelayReceipt, RelayReplayAttachment, RelayReplayLease, RelayReplayProvider } from '@feedbackrelay/react-native';
import { sendReplay, validateVideo, type Destination, type ReplayVideo } from './delivery';
export interface ReplayOptions { fps?: 'auto' | number }
export interface ReplayPreview {
  uri?: string; video?: Blob; omitted?: string; byteSize: number; width: number; height: number; durationMs: number;
  startedBeforeEventMs?: number; endedBeforeEventMs?: number; release(): void;
}
export interface ReplayRecorder extends RelayReplayProvider { readonly currentFPS: number | undefined; preview(): Promise<ReplayPreview> }
export interface NativeBridge {
  create(optionsJson: string): string; attach(optionsJson: string): string; freeze(optionsJson: string): string;
  preview(optionsJson: string): string;
  getCurrentFPS(recorderId: string): number;
  materialize(leaseId: string): Promise<string>; release(leaseId: string): boolean;
  detach(attachmentId: string): boolean; clear(recorderId: string): boolean; destroy(recorderId: string): boolean;
}
interface Entry { id: string; owner: object; scope: Destination; nativeId?: string; omitted?: string; controller?: AbortController; video?: ReplayVideo; running: boolean; cancelled: boolean; phase?: string; expiresAt: number; timer: ReturnType<typeof setTimeout>; accepted: boolean; lease: RelayReplayLease; preview?: { resolve?: (video: ReplayPreview) => void } }
const omitted = (reason: string): ReplayVideo => ({ omitted: reason, byteSize: 0, width: 0, height: 0, durationMs: 0, startedBeforeEventMs: 0, endedBeforeEventMs: 0 });
let activeRecorder: object | undefined;
export function createRecorder(native: NativeBridge | null, options: ReplayOptions = {}): ReplayRecorder {
  if (!native) throw new TypeError('RelayReplay native module is unavailable. Rebuild the native app; Expo Go is unsupported.');
  let requestedFPS: unknown; try { requestedFPS = options?.fps; } catch {}
  const fps = typeof requestedFPS === 'number' && Number.isInteger(requestedFPS) && requestedFPS >= 1 && requestedFPS <= 10 ? requestedFPS : undefined;
  let recorderId = ''; try { recorderId = native.create(JSON.stringify({ ...(fps === undefined ? {} : { fps }) })); } catch {}
  let destroyed = false; let binding: string | undefined; let running = false;
  let preview: Entry | undefined;
  const token = {};
  const attachments = new Map<object, { id: string; scope: Destination }>(); const entries = new Set<Entry>(); let queue: Entry[] = [];
  const quiet = (action: () => unknown) => { try { action(); } catch {} };
  const attachNative = (scope: Destination): string => {
    if (!scope.enabled || activeRecorder !== undefined && activeRecorder !== token) return '';
    try {
      const id = recorderId ? native.attach(JSON.stringify({ recorderId, ...scope })) : '';
      if (id) activeRecorder = token;
      return id;
    } catch { return ''; }
  };
  const releaseOwnershipIfIdle = () => {
    if (running || activeRecorder !== token) return;
    for (const attachment of attachments.values()) if (attachment.id && attachment.scope.enabled) return;
    activeRecorder = undefined;
  };
  const settlePreview = (entry: Entry, video: ReplayVideo) => {
    const resolve = entry.preview?.resolve; if (!resolve) return;
    entry.preview!.resolve = undefined;
    resolve({ ...(video.uri ? { uri: video.uri } : {}), ...(video.omitted ? { omitted: video.omitted } : {}),
      byteSize: video.byteSize, width: video.width, height: video.height, durationMs: video.durationMs, release: () => release(entry) });
  };
  const dispose = (entry: Entry) => {
    entries.delete(entry); clearTimeout(entry.timer);
    if (preview === entry) preview = undefined;
    if (entry.nativeId) quiet(() => native.release(entry.nativeId!));
    entry.nativeId = undefined; entry.video = undefined;
  };
  const release = (entry: Entry) => {
    if (entry.cancelled) return;
    entry.cancelled = true; entries.delete(entry); clearTimeout(entry.timer);
    settlePreview(entry, omitted('cancelled'));
    quiet(() => entry.controller?.abort());
    if (entry.phase === 'materializing' && entry.nativeId) { quiet(() => native.release(entry.nativeId!)); entry.nativeId = undefined; }
    if (!entry.running) dispose(entry);
  };
  const pump = () => {
    if (running || destroyed) return;
    let entry: Entry | undefined;
    while ((entry = queue.shift()) && (!entries.has(entry) || Date.now() >= entry.expiresAt)) { if (entries.has(entry)) release(entry); }
    if (!entry) return;
    const current = entry; running = true; current.running = true;
    const deadline = Math.min(current.expiresAt, Date.now() + 30_000);
    const controller = new AbortController(); current.controller = controller;
    const timer = setTimeout(() => {
      quiet(() => controller.abort());
      if (current.phase === 'materializing' && current.nativeId) quiet(() => native.release(current.nativeId!));
    }, Math.max(0, deadline - Date.now()));
    const work = async () => {
      if (!current.video) {
        current.phase = 'materializing';
        try { current.video = current.nativeId ? JSON.parse(await native.materialize(current.nativeId)) as ReplayVideo : omitted(current.omitted ?? 'capture-failed'); }
        catch { current.video = omitted('capture-failed'); }
      }
      if (current.omitted) current.video = omitted(current.omitted);
      if (!entries.has(current) || controller.signal.aborted || Date.now() >= deadline) throw new Error('Replay cancelled.');
      if (current.preview) {
        if (typeof current.video.omitted === 'string' && current.video.omitted) current.video = omitted(/^[\x20-\x7e]{1,64}$/.test(current.video.omitted) ? current.video.omitted : 'capture-failed');
        else validateVideo(current.video);
        settlePreview(current, current.video); return;
      }
      current.phase = 'uploading';
      await sendReplay(current.scope, current.id, current.video, controller.signal, deadline);
    };
    void work().then(() => { if (!current.preview || current.video?.omitted) dispose(current); }, () => {
      if (current.preview) { settlePreview(current, omitted('capture-failed')); dispose(current); }
      // Event media retains the original artifact for an explicit retry, never automatically.
    }).finally(() => {
      clearTimeout(timer); current.running = false; current.phase = undefined; current.controller = undefined; current.accepted = false;
      if (current.video?.omitted && current.nativeId) { quiet(() => native.release(current.nativeId!)); current.nativeId = undefined; }
      if (current.cancelled || !entries.has(current)) dispose(current);
      running = false; releaseOwnershipIfIdle(); pump();
    }).catch(() => {});
  };
  const clear = () => { for (const entry of [...entries]) release(entry); queue = []; if (recorderId) quiet(() => native.clear(recorderId)); };
  return {
    get currentFPS() {
      if (destroyed || !recorderId) return undefined;
      try { const value = native.getCurrentFPS(recorderId); return Number.isInteger(value) && value >= 1 && value <= 10 ? value : undefined; } catch { return undefined; }
    },
    attach(scope): RelayReplayAttachment {
      if (destroyed) throw new TypeError('Replay recorder has been destroyed.');
      const url = new URL(scope.baseUrl); url.pathname = url.pathname.replace(/\/+$/, '');
      const normalized: Destination = { ...scope, baseUrl: url.href.replace(/\/+$/, '') };
      const key = JSON.stringify([normalized.baseUrl, scope.teamId, scope.appId]);
      if (binding !== undefined && binding !== key) throw new TypeError('A replay recorder can only be shared by the same backend, team and app.');
      binding = key;
      const owner = {}; let detached = false;
      const attachment = { id: attachNative(normalized), scope: normalized };
      attachments.set(owner, attachment);
      return {
        freeze(id, isRetry, allowed): RelayReplayLease {
          let existing = [...entries].find(entry => entry.owner === owner && entry.id === id);
          if (existing && Date.now() >= existing.expiresAt) { release(existing); existing = undefined; }
          if (existing) {
            if (!allowed || !normalized.enabled) {
              existing.omitted = 'capture-disabled'; existing.video = omitted('capture-disabled'); quiet(() => existing.controller?.abort());
              if ((!existing.running || existing.phase === 'materializing') && existing.nativeId) { quiet(() => native.release(existing.nativeId!)); existing.nativeId = undefined; }
            }
            return existing.lease;
          }
          if (destroyed || detached || entries.size >= 4) return { accepted() {}, cancel() {} };
          if (!attachment.id) attachment.id = attachNative(normalized);
          let nativeId = ''; let reason: string | undefined;
          if (!allowed || !normalized.enabled) reason = 'capture-disabled';
          else if (isRetry) reason = 'retry';
          else if (!attachment.id) reason = activeRecorder !== undefined && activeRecorder !== token ? 'recorder-in-use' : 'capture-unavailable';
          else { try { nativeId = native.freeze(JSON.stringify({ attachmentId: attachment.id, submissionId: id, isRetry, allowed })); } catch {} if (!nativeId) reason = 'capture-failed'; }
          const entry = {} as Entry;
          const lease: RelayReplayLease = {
            accepted(receipt: RelayReceipt) {
              if (Date.now() >= entry.expiresAt) { release(entry); return; }
              if (!entries.has(entry) || entry.accepted || receipt.submissionId !== id) return;
              entry.accepted = true; queue.push(entry); pump();
            },
            cancel() { release(entry); },
          };
          Object.assign(entry, { id, owner, scope: normalized, nativeId: nativeId || undefined, omitted: reason, running: false, cancelled: false, accepted: false, lease, expiresAt: Date.now() + 60_000,
            timer: setTimeout(() => release(entry), 60_000) });
          entries.add(entry); return lease;
        },
        detach() {
          if (detached) return; detached = true;
          for (const entry of [...entries]) if (entry.owner === owner) release(entry);
          attachments.delete(owner); if (attachment.id) quiet(() => native.detach(attachment.id));
          releaseOwnershipIfIdle();
        },
      };
    },
    preview() {
      const unavailable = (reason: string): Promise<ReplayPreview> => Promise.resolve({ omitted: reason, byteSize: 0, width: 0, height: 0, durationMs: 0, release() {} });
      if (destroyed) return unavailable('destroyed');
      if (preview && Date.now() >= preview.expiresAt) release(preview);
      if (preview || entries.size >= 4) return unavailable('resource-pressure');
      const selected = [...attachments].find(([, attachment]) => attachment.scope.enabled);
      if (!selected) return unavailable(activeRecorder && activeRecorder !== token ? 'recorder-in-use' : 'capture-unavailable');
      const [owner, attachment] = selected;
      if (!attachment.id) attachment.id = attachNative(attachment.scope);
      if (!attachment.id) return unavailable(activeRecorder && activeRecorder !== token ? 'recorder-in-use' : 'capture-unavailable');
      let nativeId = ''; try { nativeId = native.preview(JSON.stringify({ attachmentId: attachment.id })); } catch {}
      if (!nativeId) return unavailable('capture-failed');
      return new Promise<ReplayPreview>(resolve => {
        const entry = {} as Entry;
        Object.assign(entry, { id: '', owner, scope: attachment.scope, nativeId, running: false, cancelled: false, accepted: false,
          lease: { accepted() {}, cancel() { release(entry); } }, preview: { resolve }, expiresAt: Date.now() + 60_000,
          timer: setTimeout(() => release(entry), 60_000) });
        preview = entry; entries.add(entry); queue.push(entry); pump();
      });
    },
    clear,
    destroy() {
      if (destroyed) return; destroyed = true; clear();
      for (const attachment of attachments.values()) if (attachment.id) quiet(() => native.detach(attachment.id));
      attachments.clear(); if (recorderId) quiet(() => native.destroy(recorderId)); recorderId = '';
      releaseOwnershipIfIdle();
    },
  };
}
