import { createRelayClient } from '@feedbackrelay/web';
import './style.css';

const input = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;
const button = (id: string) => document.querySelector<HTMLButtonElement>(`#${id}`)!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;
const output = document.querySelector<HTMLPreElement>('#results')!;
const pending = new Set<AbortController>();
const owners = new Set<ReturnType<typeof createRelayClient>>();
const results: unknown[] = [];
let client: ReturnType<typeof createRelayClient>;
let formClient: ReturnType<typeof createRelayClient>;
let serverURL = '';
let currentRelayId = 'contact';
let generation = 0;
let retry: { data: unknown; submissionId: string; owner: ReturnType<typeof createRelayClient>; relayId: string } | undefined;

function show(value: unknown): void {
  results.unshift(value);
  results.length = Math.min(results.length, 20);
  output.textContent = JSON.stringify(results, null, 2);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function apply(): void {
  generation++;
  for (const owner of owners) owner.destroy();
  owners.clear();
  retry = undefined;
  button('retry').disabled = true;
  try {
    serverURL = input('base-url').value.trim().replace(/\/+$/, '');
    currentRelayId = input('relay-id').value.trim();
    client = makeClient(currentRelayId);
    formClient = currentRelayId === 'contact' ? client : makeClient('contact');
    const endpoint = `${serverURL}/v1/sdk/teams/local-team/relays/contact`;
    for (const form of document.querySelectorAll<HTMLFormElement>('form[data-relay-example]')) form.action = endpoint;
    status.textContent = 'Ready. Settings are fetched when you send.';
  } catch (error) { status.textContent = message(error); }
}

function makeClient(relayId: string): ReturnType<typeof createRelayClient> {
  const owner = createRelayClient({
    appId: 'dev.relay.test.web', appVersion: '0.1.0', appBuild: 'web-test-app',
    teamId: 'local-team', relayId, publishableKey: 'pk_local_test', baseUrl: serverURL,
    screenshot: input('allow-screenshot').checked,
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

async function send(data: unknown, submissionId: string = crypto.randomUUID(), current = client, relayId = currentRelayId): Promise<void> {
  const version = generation;
  const controller = new AbortController();
  const options = {
    submissionId, signal: controller.signal, screenshot: !input('skip-screenshot').checked,
    ...(input('override-context').checked ? { context: { source: 'web-test-app', scope: 'one-send' } } : {}),
  };
  pending.add(controller);
  status.textContent = `Sending to ${relayId}…`;
  try {
    const receipt = await current.send(data, options);
    show({ relayId, receipt });
    if (generation === version) status.textContent = `Accepted: ${submissionId}.`;
  } catch (error) {
    show({ relayId, submissionId, error: message(error), cancelled: controller.signal.aborted });
    if (generation === version) {
      if ((current === client || current === formClient) && owners.has(current)) {
        retry = { data, submissionId, owner: current, relayId };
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
  const first = makeClient('no-screenshot'); const second = makeClient('diagnostic');
  void Promise.allSettled([
    send({ test: 'first relay' }, undefined, first, 'no-screenshot'),
    send(new Error('Synthetic second relay'), undefined, second, 'diagnostic'),
  ]).finally(() => { for (const owner of [first, second]) { owner.destroy(); owners.delete(owner); } });
});
button('concurrency').addEventListener('click', () => {
  const waiting = makeClient('wait');
  void Promise.allSettled(Array.from({ length: 5 }, (_, index) => send({ test: 'concurrency', index }, undefined, waiting, 'wait')))
    .finally(() => { waiting.destroy(); owners.delete(waiting); });
});
button('destroy').addEventListener('click', () => { generation++; for (const owner of owners) owner.destroy(); owners.clear(); retry = undefined; button('retry').disabled = true; status.textContent = 'Client destroyed. Apply connection to create another.'; });
button('set-context').addEventListener('click', () => {
  try { client.setContext({ source: 'web-test-app', userId: 'synthetic-demo-user' }); status.textContent = 'Demo context set for future sends.'; }
  catch (error) { status.textContent = message(error); }
});
button('clear-context').addEventListener('click', () => {
  try { client.clearContext(); status.textContent = 'Context cleared for future sends.'; }
  catch (error) { status.textContent = message(error); }
});
button('server-results').addEventListener('click', () => {
  void fetch(`${serverURL}/_test/submissions`).then(async response => {
    if (!response.ok) throw new Error('Could not read the local server records.');
    output.textContent = JSON.stringify(await response.json(), null, 2);
  }).catch(error => { status.textContent = message(error); });
});
document.querySelector<HTMLFormElement>('#enhanced-form')!.addEventListener('submit', event => {
  event.preventDefault();
  const data = new FormData(event.currentTarget as HTMLFormElement);
  // Hidden transport fields belong to the HTML endpoint, not custom submission data.
  for (const name of new Set(Array.from(data.keys()))) if (name.startsWith('_relay_')) data.delete(name);
  void send(data, undefined, formClient, 'contact');
});
window.addEventListener('pagehide', event => { if (!event.persisted) for (const owner of owners) owner.destroy(); });
apply();
