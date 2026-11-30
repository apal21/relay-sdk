import { createRelayClient, RelaySendError } from '@feedbackrelay/web';
import { createReplayRecorder } from '@feedbackrelay/web/replay';
import './style.css';

const input = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;
const button = (id: string) => document.querySelector<HTMLButtonElement>(`#${id}`)!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;
const output = document.querySelector<HTMLPreElement>('#results')!;
const collectedOutput = document.querySelector<HTMLPreElement>('#collected')!;
const screenshotImage = document.querySelector<HTMLImageElement>('#screenshot-preview')!;
const previewVideo = document.querySelector<HTMLVideoElement>('#replay-video')!;
const previewStatus = document.querySelector<HTMLParagraphElement>('#preview-status')!;
const fpsOutput = document.querySelector<HTMLParagraphElement>('#current-fps')!;
const pending = new Set<AbortController>();
const owners = new Set<ReturnType<typeof createRelayClient>>();
const peers = new Map<string, ReturnType<typeof createRelayClient>>();
const results: unknown[] = [];
const collected: unknown[] = [];
let client: ReturnType<typeof createRelayClient>;
let formClient: ReturnType<typeof createRelayClient>;
let serverURL = '';
let currentRelayId = 'contact';
let generation = 0;
let sendSequence = 0;
let replay: ReturnType<typeof createReplayRecorder> | undefined;
let appliedFPS: number | 'auto' = 'auto';
let fpsTimer: ReturnType<typeof setInterval> | undefined;
let previewVersion = 0;
let previewURL: string | undefined;
let screenshotURL: string | undefined;
let releasePreview: (() => void) | undefined;
let retry: { data: unknown; submissionId: string; owner: ReturnType<typeof createRelayClient>; relayId: string } | undefined;

function show(value: unknown): void {
  results.unshift(value);
  results.length = Math.min(results.length, 20);
  output.textContent = JSON.stringify(results, null, 2);
}

function showCollected(json: string): void {
  try {
    if (json.length > 1024 * 1024) return;
    collected.unshift(JSON.parse(json));
    collected.length = Math.min(collected.length, 5);
    collectedOutput.textContent = JSON.stringify(collected, null, 2);
  } catch { /* The local viewer must not interrupt SDK delivery. */ }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function showFPS(): void {
  const fps = document.hidden ? undefined : replay?.currentFPS;
  fpsOutput.textContent = fps === undefined ? 'Replay FPS: Unavailable' : `${appliedFPS === 'auto' ? 'Auto' : 'Fixed'} · ${fps} FPS`;
}

function stopFPS(): void { clearInterval(fpsTimer); fpsTimer = undefined; }
function refreshFPS(): void {
  stopFPS(); showFPS();
  if (!document.hidden && replay && owners.size) fpsTimer = setInterval(showFPS, 1_000);
}

function clearPreview(text = 'No preview yet.'): void {
  previewVersion++;
  button('preview-video').disabled = false;
  try { previewVideo.pause(); previewVideo.removeAttribute('src'); previewVideo.load(); } catch {}
  previewVideo.hidden = true;
  if (previewURL) URL.revokeObjectURL(previewURL);
  previewURL = undefined;
  screenshotImage.removeAttribute('src'); screenshotImage.hidden = true;
  if (screenshotURL) URL.revokeObjectURL(screenshotURL);
  screenshotURL = undefined;
  try { releasePreview?.(); } catch {}
  releasePreview = undefined;
  previewStatus.textContent = text;
}

async function preview(automatic = false): Promise<void> {
  if (!automatic && button('preview-video').disabled) return;
  const recorder = replay;
  if (!recorder || !owners.size) { previewStatus.textContent = 'Replay is off.'; return; }
  clearPreview();
  const version = previewVersion;
  button('preview-video').disabled = true;
  previewStatus.textContent = 'Preparing local video…';
  try {
    const clip = await recorder.preview();
    if (version !== previewVersion) { clip.release(); return; }
    releasePreview = () => clip.release();
    if ('omitted' in clip) { clearPreview(`Video unavailable: ${clip.omitted}.`); return; }
    previewURL = URL.createObjectURL(clip.video);
    clip.release(); releasePreview = undefined;
    previewVideo.src = previewURL; previewVideo.hidden = false;
    previewStatus.textContent = `${clip.width} × ${clip.height} · ${(clip.durationMs / 1000).toFixed(1)} seconds · local only`;
  } catch (error) {
    if (version === previewVersion) clearPreview(`Preview unavailable: ${message(error)}`);
  } finally { if (version === previewVersion) button('preview-video').disabled = false; }
}

function apply(): void {
  generation++;
  clearPreview();
  collected.length = 0; collectedOutput.textContent = 'No data collected yet.';
  for (const owner of owners) owner.destroy();
  owners.clear(); peers.clear();
  replay?.destroy(); replay = undefined;
  retry = undefined;
  button('retry').disabled = true;
  try {
    serverURL = input('base-url').value.trim().replace(/\/+$/, '');
    currentRelayId = input('relay-id').value.trim();
    const fps = document.querySelector<HTMLSelectElement>('#replay-fps')!.value;
    appliedFPS = fps === 'auto' ? 'auto' : Number(fps);
    if (input('enable-replay').checked) replay = createReplayRecorder({ fps: appliedFPS });
    client = makeClient(currentRelayId);
    formClient = currentRelayId === 'contact' ? client : makeClient('contact');
    const endpoint = `${serverURL}/v1/sdk/teams/local-team/relays/contact`;
    for (const form of document.querySelectorAll<HTMLFormElement>('form[data-relay-example]')) form.action = endpoint;
    status.textContent = replay ? 'Ready. Replay records up to the last 10 seconds. Move or scroll before sending.' : 'Ready. Replay is off.';
  } catch (error) { status.textContent = message(error); }
  refreshFPS();
}

function makeClient(relayId: string): ReturnType<typeof createRelayClient> {
  const owner = createRelayClient({
    appId: 'dev.relay.test.web', appVersion: '0.1.0', appBuild: 'web-test-app',
    teamId: 'local-team', relayId, publishableKey: 'pk_local_test', baseUrl: serverURL,
    screenshot: input('allow-screenshot').checked,
    ...(replay ? { replay } : {}),
    context: { source: 'web-test-app', userId: 'synthetic-demo-user' },
  });
  owners.add(owner);
  return owner;
}

function sample(): unknown {
  const choice = document.querySelector<HTMLSelectElement>('#payload')!.value;
  switch (choice) {
    case 'string': return 'Synthetic feedback from the browser';
    case 'error': return Object.assign(new Error('Synthetic checkout failure', { cause: new Error('Synthetic cause') }), { code: 'DEMO' });
    case 'circular': {
      const value: Record<string, unknown> = { screen: 'help', count: 2, password: 'synthetic-secret' };
      value.self = value;
      return value;
    }
    case 'types': return { empty: null, missing: undefined, flag: true, notANumber: NaN,
      date: new Date(0), bytes: new Uint8Array([1, 2, 3]), tags: new Set(['one', 'two']), map: new Map([['a', 1]]), largeInteger: 9007199254740993n };
    case 'getter': return { get value() { throw new Error('This getter must not run.'); } };
    case 'large': return { message: 'x'.repeat(70 * 1024) };
    case 'file': {
      const data = new FormData();
      data.append('topic', 'support'); data.append('topic', 'idea');
      const files = input('sample-files').files;
      if (files?.length) for (const file of files) data.append('attachment', file);
      else {
        data.append('attachment', new File(['Synthetic text file\n'], 'test.txt', { type: 'text/plain' }));
        data.append('attachment', new File([new Uint8Array([0, 1, 255])], 'sample.bin', { type: 'application/octet-stream' }));
      }
      return data;
    }
    case 'blob': return new Blob([new Uint8Array([0, 1, 255])], { type: 'application/octet-stream' });
    default: return JSON.parse(document.querySelector<HTMLTextAreaElement>('#json')!.value);
  }
}

async function send(data: unknown, submissionId?: string, current = client, relayId = currentRelayId): Promise<void> {
  const version = generation;
  const sequence = ++sendSequence;
  const controller = new AbortController();
  const screenshot = !input('skip-screenshot').checked && input('allow-screenshot').checked;
  if (!submissionId) {
    retry = undefined; button('retry').disabled = true;
    if (replay && screenshot) void preview(true);
    else clearPreview(screenshot ? 'No preview yet.' : 'Media disabled for this send.');
  }
  const mediaVersion = previewVersion;
  const options = {
    ...(submissionId ? { submissionId } : {}), signal: controller.signal, screenshot,
    onCollected: (json: string, image?: Blob) => {
      if (generation !== version) return;
      showCollected(json);
      if (submissionId || mediaVersion !== previewVersion || !screenshot || replay) return;
      try {
        if (image) {
          if (screenshotURL) URL.revokeObjectURL(screenshotURL);
          screenshotURL = URL.createObjectURL(image);
          screenshotImage.src = screenshotURL; screenshotImage.hidden = false;
        }
        previewStatus.textContent = image ? 'Captured screenshot · local only' : 'Screenshot unavailable.';
      } catch { /* The local image viewer must not interrupt SDK delivery. */ }
    },
    ...(input('override-context').checked ? { context: { source: 'web-test-app', scope: 'one-send' } } : {}),
  };
  pending.add(controller);
  status.textContent = `Sending to ${relayId}…`;
  try {
    const receipt = await current.send(data, options);
    show({ relayId, receipt });
    if (generation === version && sequence === sendSequence) status.textContent = `Accepted: ${receipt.submissionId}.`;
  } catch (error) {
    const failedId = error instanceof RelaySendError ? error.submissionId : submissionId;
    show({ relayId, submissionId: failedId, error: message(error), cancelled: controller.signal.aborted });
    if (generation === version && sequence === sendSequence) {
      if (failedId && (current === client || current === formClient) && owners.has(current)) {
        retry = { data, submissionId: failedId, owner: current, relayId };
        button('retry').disabled = false;
      }
      status.textContent = message(error);
    }
  } finally { pending.delete(controller); }
}

async function sendSample(): Promise<void> {
  try { await send(sample()); }
  catch (error) { status.textContent = message(error); }
}

button('apply').addEventListener('click', apply);
input('relay-id').addEventListener('change', apply);
button('send').addEventListener('click', () => { void sendSample(); });
button('retry').addEventListener('click', () => {
  const saved = retry;
  if (!saved) return;
  retry = undefined; button('retry').disabled = true;
  void send(saved.data, saved.submissionId, saved.owner, saved.relayId);
});
button('cancel').addEventListener('click', () => {
  for (const controller of pending) controller.abort();
  status.textContent = 'Cancellation requested for active sends.';
});
button('multiple').addEventListener('click', () => {
  const peer = (id: string) => { let owner = peers.get(id); if (!owner) { owner = makeClient(id); peers.set(id, owner); } return owner; };
  const first = peer('contact'); const second = peer('diagnostic');
  void Promise.allSettled([
    send({ test: 'first relay' }, undefined, first, 'contact'),
    send(new Error('Synthetic second relay'), undefined, second, 'diagnostic'),
  ]); // Keep clients alive for their independent video uploads; Apply/Destroy releases them.
});
button('concurrency').addEventListener('click', () => {
  const waiting = makeClient('wait');
  void Promise.allSettled(Array.from({ length: 5 }, (_, index) => send({ test: 'concurrency', index }, undefined, waiting, 'wait')))
    .finally(() => { waiting.destroy(); owners.delete(waiting); });
});
button('destroy').addEventListener('click', () => { generation++; clearPreview(); for (const owner of owners) owner.destroy(); owners.clear(); peers.clear(); retry = undefined; button('retry').disabled = true; status.textContent = 'Client destroyed. Apply connection to create another.'; refreshFPS(); });
button('clear-replay').addEventListener('click', () => { clearPreview(); replay?.clear(); status.textContent = replay ? 'Replay history cleared.' : 'Replay is off.'; refreshFPS(); });
button('destroy-replay').addEventListener('click', () => { clearPreview(); replay?.destroy(); status.textContent = 'Recorder destroyed. Data sends still work. Apply connection to create another recorder.'; refreshFPS(); });
button('preview-video').addEventListener('click', () => { void preview(); });
for (const id of ['allow-screenshot', 'skip-screenshot']) input(id).addEventListener('change', () => {
  if (!input('allow-screenshot').checked || input('skip-screenshot').checked) clearPreview('Media disabled.');
});
button('set-context').addEventListener('click', () => {
  try { client.setContext({ source: 'web-test-app', userId: 'synthetic-demo-user' }); status.textContent = 'Demo context set for future sends.'; }
  catch (error) { status.textContent = message(error); }
});
button('clear-context').addEventListener('click', () => {
  try { client.clearContext(); status.textContent = 'Context cleared for future sends.'; }
  catch (error) { status.textContent = message(error); }
});
document.querySelector<HTMLFormElement>('#enhanced-form')!.addEventListener('submit', event => {
  event.preventDefault();
  const data = new FormData(event.currentTarget as HTMLFormElement);
  // Hidden transport fields belong to the HTML endpoint, not custom submission data.
  for (const name of new Set(Array.from(data.keys()))) if (name.startsWith('_relay_')) data.delete(name);
  void send(data, undefined, formClient, 'contact');
});
document.addEventListener('visibilitychange', refreshFPS);
window.addEventListener('pageshow', refreshFPS);
window.addEventListener('pagehide', event => { stopFPS(); clearPreview(); if (!event.persisted) { for (const owner of owners) owner.destroy(); replay?.destroy(); } });
apply();
