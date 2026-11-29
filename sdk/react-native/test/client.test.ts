import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFeedbackClient, type NativeBridge, type SubmitRequest } from '../src/client';
import type { FeedbackReport } from '../src/types';
import { nativeDiagnostics } from './diagnostics.fixture';
import { snapshotPayload } from '../src/payload';

const tick = () => new Promise(resolve => setImmediate(resolve));
function mock() {
  let requested: ((event: SubmitRequest) => void) | undefined;
  let cancelled: ((event: {attemptId: string}) => void) | undefined;
  const calls: {method: string; args: unknown[]}[] = [];
  const native: NativeBridge = {
    async initialize(...args) { assert.ok(requested && cancelled, 'listeners precede native initialization'); calls.push({method: 'initialize', args}); },
    async refreshConfiguration() { calls.push({method:'refreshConfiguration',args:[]}); },
    async open(...args) { calls.push({method: 'open', args}); return 'presented'; },
    async invoke(...args) { calls.push({method: 'invoke', args}); return JSON.stringify({ status: 'submitted', reportId: '8d81e8dd-5df6-43c6-a420-170ed02e8000' }); },
    async close() { calls.push({method:'close',args:[]}); },
    async replaceContext(...args) { calls.push({method:'replaceContext',args}); },
    async clearContext() {}, async setScreenshotEnabled() {}, async setShakeEnabled() {},
    async shutdown() { calls.push({method:'shutdown',args:[]}); },
    async completeSubmit(...args) { calls.push({method:'completeSubmit',args}); },
    onSubmitRequested(listener) { requested = listener; return {remove(){requested = undefined;}}; },
    onSubmitCancelled(listener) { cancelled = listener; return {remove(){cancelled = undefined;}}; },
  };
  return {native,calls,request(event: SubmitRequest){ requested?.(event); },cancel(attemptId: string){cancelled?.({attemptId});},listeners(){return Boolean(requested || cancelled);}};
}
const metadata = {
  type: 'form',
  id:'stable-report',invokedAt:'2026-11-27T00:00:00Z',trigger:'code',message:'Broken layout',
  app:{id:'example.app'},sdk:{name:'feedback-react-native',version:'0.1.0',platform:'react-native'},device:{},context:{},
  screenshot:{mimeType:'image/png',width:120,height:200,byteSize:1234},
};
const request = (attemptId = 'attempt-1', screenshotUri = 'file:///private/feedback.png'): SubmitRequest => ({attemptId,reportJson:JSON.stringify(metadata),screenshotUri});

test('invoke normalizes error data and sends one typed native invocation', async () => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  await feedback.initialize({ onSubmit: async () => {} });
  const input = Object.assign(new Error('problem', { cause: new Error('cause') }), { token: 'private' });
  const id = '8d81e8dd-5df6-43c6-a420-170ed02e8000';
  const result = await feedback.invoke(input, { context: { screen: 'Checkout' }, screenshotEnabled: false, reportId: id });
  assert.deepEqual(result, { status: 'submitted', reportId: id });
  const options = JSON.parse(m.calls.find(call => call.method === 'invoke')!.args[0] as string);
  assert.equal(options.data.type, 'error'); assert.equal(options.data.value.message, 'problem');
  assert.deepEqual(options.data.value.token, { $type: 'redacted' }); assert.equal(options.data.value.cause.message, 'cause');
  assert.equal(options.screenshotEnabled, false); assert.equal(options.reportId, id);
  await feedback.shutdown();
});

test('invoke reads its report ID once and validates the same value sent to native', async () => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  await feedback.initialize({ onSubmit: async () => {} });
  let reads = 0; const id = '8d81e8dd-5df6-43c6-a420-170ed02e8000';
  await feedback.invoke('input', { get reportId() { reads++; return reads === 1 ? id : 'invalid'; } });
  assert.equal(reads, 1);
  assert.equal(JSON.parse(m.calls.find(call => call.method === 'invoke')!.args[0] as string).reportId, id);
  await feedback.shutdown();
});

test('invoke does not reach native if input normalization starts shutdown', async () => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  await feedback.initialize({ onSubmit: async () => {} });
  let shutdown: Promise<void> | undefined;
  const input = new Proxy({}, { ownKeys() { shutdown = feedback.shutdown(); return []; } });
  await assert.rejects(feedback.invoke(input), /initialize/);
  await shutdown;
  assert.equal(m.calls.filter(call => call.method === 'invoke').length, 0);
});

test('invoke reports failed native events with their retry ID and rejects malformed results', async () => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  await assert.rejects(feedback.invoke('before initialization'), /initialize/);
  await feedback.initialize({ onSubmit: async () => {} });
  const id = '8d81e8dd-5df6-43c6-a420-170ed02e8000';
  m.native.invoke = async () => JSON.stringify({ status: 'failed', reportId: id, message: 'private token' });
  await assert.rejects(feedback.invoke({ count: 42 }), error => {
    assert.equal((error as { reportId: string }).reportId, id); assert.ok(!(error as Error).message.includes('private token')); return true;
  });
  m.native.invoke = async () => JSON.stringify({ status: 'unknown' });
  await assert.rejects(feedback.invoke('invalid'), /Invalid trigger/);
  await feedback.shutdown();
});

test('headless invocation waits for the JS handler before acknowledging the native image', async () => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  let finish!: () => void; let complete!: (value: string) => void; let received: FeedbackReport | undefined;
  await feedback.initialize({ onSubmit: async report => { received = report; await new Promise<void>(resolve => { finish = resolve; }); } });
  m.native.invoke = () => {
    m.request({ ...request('event-attempt'), reportJson: JSON.stringify({ ...metadata, type: 'event', data: snapshotPayload(new Error('problem')) }) });
    return new Promise<string>(resolve => { complete = resolve; });
  };
  m.native.completeSubmit = async (attemptId, success) => { assert.equal(attemptId, 'event-attempt'); assert.equal(success, true); complete(JSON.stringify({ status: 'submitted', reportId: metadata.id })); };
  let done = false;
  const pending = feedback.invoke('input').then(result => { done = true; return result; });
  await tick(); assert.equal(done, false); assert.equal(received?.type, 'event');
  assert.equal(received?.screenshot?.uri, 'file:///private/feedback.png');
  finish(); await pending; assert.equal(done, true);
  await feedback.shutdown();
});

test('delivery supplies native remote configuration without app-managed shake settings', async () => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  const service = { baseUrl: 'https://api.example.test', projectId: 'project', triggerId: 'form', publishableKey: 'pk_example', timeoutMs: 5000 };
  await feedback.initialize({ delivery: service });
  assert.deepEqual(JSON.parse(m.calls[0].args[0] as string), { remoteConfiguration: service });
  await feedback.refreshConfiguration();
  assert.equal(m.calls.at(-1)?.method, 'refreshConfiguration');
  await feedback.shutdown();
});

test('custom submission can use backend settings and rejects a second configuration service', async () => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  const service = { baseUrl: 'https://api.example.test', projectId: 'project', triggerId: 'form', publishableKey: 'pk_example' };
  await assert.rejects(feedback.initialize({ delivery: service, remoteConfiguration: service } as never), /already supplies/);
  await assert.rejects(feedback.initialize({ onSubmit: async () => {}, remoteConfiguration: { ...service, baseUrl: 'file:///tmp' } }));
  assert.equal(m.listeners(), false);
  await feedback.initialize({ onSubmit: async () => {}, remoteConfiguration: service });
  assert.deepEqual(JSON.parse(m.calls[0].args[0] as string).remoteConfiguration, service);
  await feedback.shutdown();
});

test('configuration failures clean up listeners and initialization remains retryable', async () => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  const initialize = m.native.initialize;
  m.native.initialize = async () => { throw new Error('Configuration unavailable'); };
  await assert.rejects(feedback.initialize({ onSubmit: async () => {} }), /Configuration unavailable/);
  assert.equal(m.listeners(), false);
  await assert.rejects(feedback.refreshConfiguration(), /initialize/);
  m.native.initialize = initialize;
  await feedback.initialize({ onSubmit: async () => {} });
  let resolve!: () => void;
  m.native.refreshConfiguration = () => new Promise<void>(finish => { resolve = finish; });
  let completed = false;
  const refresh = feedback.refreshConfiguration().then(() => { completed = true; });
  await tick(); assert.equal(completed, false);
  resolve(); await refresh; assert.equal(completed, true);
  await feedback.shutdown();
});

test('awaits host success and adds only a file URI to the screenshot', async () => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  let finish!: () => void; let received: FeedbackReport | undefined;
  await feedback.initialize({onSubmit: async report => {received=report; await new Promise<void>(r=>{finish=r;});}});
  m.request(request()); await tick();
  assert.equal(m.calls.filter(c=>c.method==='completeSubmit').length,0);
  assert.equal(received?.screenshot?.uri,'file:///private/feedback.png');
  assert.equal('data' in received!.screenshot!,false);
  finish(); await tick();
  assert.deepEqual(m.calls.at(-1),{method:'completeSubmit',args:['attempt-1',true,'']});
  await feedback.shutdown(); assert.equal(m.listeners(),false);
});

test('host rejection retains report identity for a fresh retry and hides error secrets', async () => {
  const m=mock(); const feedback=createFeedbackClient(m.native); const ids:string[]=[];
  await feedback.initialize({onSubmit:async report=>{ids.push(report.id);throw new Error('secret-token');}});
  m.request(request()); await tick(); m.request(request('attempt-2')); await tick();
  assert.deepEqual(ids,['stable-report','stable-report']);
  const completions=m.calls.filter(c=>c.method==='completeSubmit');
  assert.equal(completions.length,2); assert.equal(completions[0].args[1],false);
  assert.ok(!JSON.stringify(completions).includes('secret-token'));
  await feedback.shutdown();
});

test('nested native diagnostics stay detached across custom-handler failure, cancellation and retry', async () => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  const opening = { ...metadata, device: nativeDiagnostics() };
  const expected = nativeDiagnostics();
  const reportJson = JSON.stringify(opening);
  const reports: FeedbackReport[] = []; const signals: AbortSignal[] = [];
  let finishCancelled!: () => void;
  await feedback.initialize({ onSubmit: async (report, { signal }) => {
    reports.push(report); signals.push(signal);
    assert.deepEqual(report.device, expected);
    assert.equal(report.id, opening.id); assert.equal(report.invokedAt, opening.invokedAt);
    if (reports.length === 1) {
      (report.device.safeAreaInsets as Record<string, number | string>).top = 999;
      (report.device.viewport as Record<string, number | string>).width = 1;
      throw new Error('retry this draft');
    }
    if (reports.length === 2) await new Promise<void>(resolve => { finishCancelled = resolve; });
  } });
  const submit = (attemptId: string) => m.request({ attemptId, reportJson, screenshotUri: '' });
  submit('failed'); await tick();
  assert.deepEqual(m.calls.at(-1), { method: 'completeSubmit', args: ['failed', false, ''] });
  // Neither caller-owned source changes nor a prior handler's nested mutations reach a retry.
  (opening.device.safeAreaInsets as Record<string, number | string>).bottom = 999;
  submit('cancelled'); await tick();
  assert.notEqual(reports[0].device.safeAreaInsets, reports[1].device.safeAreaInsets);
  m.cancel('cancelled'); assert.equal(signals[1].aborted, true);
  submit('retried'); await tick();
  finishCancelled(); await tick();
  assert.deepEqual(reports[2].device, expected);
  assert.equal(signals[2].aborted, false);
  assert.deepEqual(m.calls.filter(call => call.method === 'completeSubmit').map(call => call.args), [
    ['failed', false, ''], ['retried', true, ''],
  ]);
  await feedback.shutdown();
});

test('built-in delivery preserves nested native diagnostics and opening identity across cancelled retries', async t => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  const opening = { ...metadata, device: nativeDiagnostics('android') };
  const expected = nativeDiagnostics('android'); const reportJson = JSON.stringify(opening);
  const requests: { body: FeedbackReport; signal: AbortSignal }[] = [];
  let finishCancelled!: () => void;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as FeedbackReport;
    requests.push({ body, signal: init.signal as AbortSignal });
    if (requests.length === 1) return { ok: false } as Response;
    if (requests.length === 2) await new Promise<void>(resolve => { finishCancelled = resolve; });
    return { ok: true, json: async () => ({ receipt: { eventId: 'event-1', reportId: body.id, receivedAt: '2026-11-27T00:01:00Z' } }) } as Response;
  });
  await feedback.initialize({ delivery: { baseUrl: 'https://api.example.test', projectId: 'project', triggerId: 'form', publishableKey: 'pk_example' } });
  const submit = (attemptId: string) => m.request({ attemptId, reportJson, screenshotUri: '' });
  submit('failed'); await tick();
  (requests[0].body.device.safeAreaInsets as Record<string, number | string>).top = 999;
  (opening.device.viewport as Record<string, number | string>).width = 1;
  submit('cancelled'); await tick();
  m.cancel('cancelled'); assert.equal(requests[1].signal.aborted, true);
  submit('retried'); await tick(); finishCancelled(); await tick();
  for (const { body } of requests.slice(1)) {
    assert.deepEqual(body.device, expected);
    assert.equal(body.id, opening.id); assert.equal(body.invokedAt, opening.invokedAt);
    assert.equal(body.sdk.platform, 'react-native'); assert.equal(body.screenshot, undefined);
  }
  assert.deepEqual(m.calls.filter(call => call.method === 'completeSubmit').map(call => call.args), [
    ['failed', false, ''], ['retried', true, ''],
  ]);
  assert.equal(requests[2].signal.aborted, false);
  await feedback.shutdown();
});

test('native cancellation aborts host work and ignores its late resolution', async () => {
  const m=mock(); const feedback=createFeedbackClient(m.native);
  let signal!:AbortSignal; let finish!:()=>void;
  await feedback.initialize({onSubmit:async (_report,options)=>{signal=options.signal;await new Promise<void>(r=>{finish=r;});}});
  m.request(request()); await tick(); m.cancel('attempt-1');
  assert.equal(signal.aborted,true); finish(); await tick();
  assert.equal(m.calls.filter(c=>c.method==='completeSubmit').length,0);
  await feedback.shutdown();
});

test('shutdown cancels attempts, removes listeners, and permits explicit reinitialization', async () => {
  const m=mock(); const feedback=createFeedbackClient(m.native); let signal!:AbortSignal;
  await feedback.initialize({onSubmit:async (_report,options)=>{signal=options.signal;await new Promise(()=>{});}});
  m.request(request()); await tick(); await feedback.shutdown();
  assert.equal(signal.aborted,true);assert.equal(m.listeners(),false);
  await assert.rejects(feedback.open(),/initialize/);
  await feedback.initialize({onSubmit:async()=>{}}); await feedback.shutdown();
});

test('removed screenshot is absent, duplicate pending events invoke the host once', async () => {
  const m=mock(); const feedback=createFeedbackClient(m.native); let count=0;let finish!:()=>void;
  await feedback.initialize({onSubmit:async report=>{count++;assert.equal(report.screenshot,undefined);await new Promise<void>(r=>{finish=r;});}});
  m.request(request('attempt-1',''));m.request(request('attempt-1','')); await tick();
  assert.equal(count,1);finish();await tick();await feedback.shutdown();
});

test('context is detached and validates unsupported values and cycles', async () => {
  const m=mock(); const feedback=createFeedbackClient(m.native);const context={user:{id:'before'}};
  await feedback.initialize({context,onSubmit:async()=>{}}); context.user.id='after';
  assert.equal(JSON.parse(m.calls[0].args[0] as string).context.user.id,'before');
  const perOpen={user:{id:'opening'}};const opening=feedback.open({context:perOpen});perOpen.user.id='changed';await opening;
  assert.equal(JSON.parse(m.calls.at(-1)!.args[0] as string).context.user.id,'opening');
  const circular:any={};circular.self=circular;
  await assert.rejects(feedback.replaceContext(circular),/cycles/);
  await assert.rejects(feedback.replaceContext({number:Infinity}),/JSON/);
  await assert.rejects(feedback.replaceContext({value:'😀'.repeat(20000)}),/64 KiB/);
  await feedback.shutdown();
});

test('requires host Promise and reports missing native installation predictably', async () => {
  const m=mock();const feedback=createFeedbackClient(m.native);
  await assert.rejects(feedback.initialize({} as any),/onSubmit/);
  await feedback.initialize({onSubmit:(()=>undefined) as any});m.request(request());await tick();
  assert.equal(m.calls.at(-1)!.args[1],false);await feedback.shutdown();
  await assert.rejects(createFeedbackClient(null).initialize({onSubmit:async()=>{}}),/Rebuild/);
});

test('unmount during asynchronous initialization waits and releases the native client', async () => {
  const m=mock(); let initialized!:()=>void;
  const original=m.native.initialize;
  m.native.initialize=async json=>{await original(json);await new Promise<void>(resolve=>{initialized=resolve;});};
  const feedback=createFeedbackClient(m.native);
  const start=feedback.initialize({onSubmit:async()=>{}});
  const stop=feedback.shutdown(); await tick(); initialized(); await Promise.all([start,stop]);
  assert.equal(m.listeners(),false);assert.equal(m.calls.at(-1)!.method,'shutdown');
});

test('concurrent shutdown shares teardown and initialization waits for completed cleanup', async () => {
  const m=mock();let finish!:()=>void;let shutdownCount=0;
  m.native.shutdown=async()=>{shutdownCount++;await new Promise<void>(resolve=>{finish=resolve;});};
  const feedback=createFeedbackClient(m.native);await feedback.initialize({onSubmit:async()=>{}});
  const first=feedback.shutdown();const second=feedback.shutdown();
  const restart=feedback.initialize({onSubmit:async()=>{}});
  await tick();
  assert.equal(shutdownCount,1);finish();await Promise.all([first,second,restart]);assert.equal(m.listeners(),true);
  m.native.shutdown=async()=>{};await feedback.shutdown();
});

test('an abort-triggered restart runs after the old teardown and keeps its listeners', async () => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  let restart: Promise<void> | undefined; let newSubmissions = 0;
  await feedback.initialize({onSubmit: async (_report, {signal}) => {
    signal.addEventListener('abort', () => { restart = feedback.initialize({onSubmit: async () => {newSubmissions++;}}); });
    await new Promise(() => {});
  }});
  m.request(request()); await tick();
  await feedback.shutdown(); await restart;
  assert.deepEqual(m.calls.filter(call => call.method === 'initialize' || call.method === 'shutdown').map(call => call.method), ['initialize','shutdown','initialize']);
  assert.equal(m.listeners(), true);
  m.request(request('new-attempt')); await tick();
  assert.equal(newSubmissions, 1);
  await feedback.shutdown();
});

test('rapid setup-cleanup-setup-cleanup releases both native lifetimes', async () => {
  const m = mock(); let release!: () => void; let starts = 0;
  const initialize = m.native.initialize;
  m.native.initialize = async json => {
    await initialize(json);
    if (++starts === 1) await new Promise<void>(resolve => {release = resolve;});
  };
  const feedback = createFeedbackClient(m.native);
  const first = feedback.initialize({onSubmit: async () => {}});
  const cleanup = feedback.shutdown();
  const second = feedback.initialize({onSubmit: async () => {}});
  const secondCleanup = feedback.shutdown();
  await tick(); release();
  await Promise.all([first, cleanup, second, secondCleanup]);
  assert.deepEqual(m.calls.filter(call => call.method === 'initialize' || call.method === 'shutdown').map(call => call.method), ['initialize','shutdown','initialize','shutdown']);
  assert.equal(m.listeners(), false);
  await assert.rejects(feedback.open(), /initialize/);
});

test('restart snapshots its context and handler before awaiting earlier teardown', async () => {
  const m = mock(); let finish!: () => void;
  m.native.shutdown = async () => {await new Promise<void>(resolve => {finish = resolve;});};
  const feedback = createFeedbackClient(m.native);
  await feedback.initialize({onSubmit: async () => {}});
  const stop = feedback.shutdown(); await tick();
  let submissions = 0;
  const config = {context: {user: {id: 'before'}}, onSubmit: async () => {submissions++;}};
  const restart = feedback.initialize(config);
  config.context.user.id = 'after'; config.onSubmit = undefined as any;
  finish(); await Promise.all([stop, restart]);
  const initializations = m.calls.filter(call => call.method === 'initialize');
  assert.equal(JSON.parse(initializations[1].args[0] as string).context.user.id, 'before');
  m.request(request()); await tick(); assert.equal(submissions, 1);
  m.native.shutdown = async () => {}; await feedback.shutdown();
});

test('context getters are read once and custom JSON hooks cannot replace the snapshot', async () => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  let reads = 0; let hookCalls = 0;
  const context = Object.defineProperties({}, {
    value: {enumerable: true, get() {reads++; return reads === 1 ? 'validated' : Infinity;}},
    toJSON: {value() {hookCalls++; return ['unvalidated'];}},
  });
  await feedback.initialize({context: context as any, onSubmit: async () => {}});
  assert.deepEqual(JSON.parse(m.calls[0].args[0] as string).context, {value: 'validated'});
  assert.equal(reads, 1); assert.equal(hookCalls, 0);
  await feedback.replaceContext(JSON.parse('{"__proto__":{"preserved":true}}'));
  const copied = JSON.parse(m.calls.at(-1)!.args[0] as string);
  assert.equal(Object.hasOwn(copied, '__proto__'), true);
  assert.deepEqual(copied.__proto__, {preserved: true});
  assert.equal(({} as any).preserved, undefined);
  let iterated = false; const values = [1, 2];
  values[Symbol.iterator] = function* () { iterated = true; yield 99; };
  await feedback.replaceContext({ values });
  assert.deepEqual(JSON.parse(m.calls.at(-1)!.args[0] as string), { values: [1, 2] });
  assert.equal(iterated, false);
  await feedback.shutdown();
});

test('duplicate requests remain suppressed until native acknowledgement settles', async () => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  let finish!: () => void; let submissions = 0;
  m.native.completeSubmit = async () => {await new Promise<void>(resolve => {finish = resolve;});};
  await feedback.initialize({onSubmit: async () => {submissions++;}});
  m.request(request()); await tick();
  m.request(request()); await tick(); assert.equal(submissions, 1);
  finish(); await tick(); await feedback.shutdown();
});

test('public operations reject during an enqueued teardown', async () => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  await feedback.initialize({onSubmit: async () => {}});
  const stop = feedback.shutdown();
  await assert.rejects(feedback.open(), /initialize/);
  await stop;
});

test('StrictMode setup-cleanup-setup serializes even before first initialization settles', async () => {
  const m=mock();let release!:()=>void;let starts=0;
  const original=m.native.initialize;
  m.native.initialize=async json=>{await original(json);if(++starts===1)await new Promise<void>(resolve=>{release=resolve;});};
  const feedback=createFeedbackClient(m.native);
  const first=feedback.initialize({onSubmit:async()=>{}});const cleanup=feedback.shutdown();
  const second=feedback.initialize({onSubmit:async()=>{}});await tick();release();await Promise.all([first,cleanup,second]);
  assert.equal(starts,2);assert.equal(m.listeners(),true);await feedback.shutdown();
});

test('delivery rejects mixed modes and shows a safe oversized-image error through acknowledgement', async () => {
  const m = mock(); const feedback = createFeedbackClient(m.native);
  const delivery = { baseUrl: 'https://api.example.test', projectId: 'project', triggerId: 'form', publishableKey: 'pk_example' };
  await assert.rejects(feedback.initialize({ delivery, onSubmit: async () => {} } as any), /exactly one/i);
  await feedback.initialize({ delivery });
  const oversized = { ...metadata, screenshot: { ...metadata.screenshot, byteSize: 8 * 1024 * 1024 + 1 } };
  m.request({ ...request(), reportJson: JSON.stringify(oversized) }); await tick();
  assert.deepEqual(m.calls.at(-1), { method: 'completeSubmit', args: ['attempt-1', false, 'Screenshot exceeds 8 MiB. Remove it and try again.'] });
  await feedback.shutdown();
});
