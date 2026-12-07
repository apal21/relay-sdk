import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { Agent, request as httpRequest } from 'node:http';
import { createTestServer, createStorageServer, teamId, publishableKey } from './server.mjs';

async function fixture(t, options = {}) {
  const fixtures = JSON.parse(await readFile(new URL('./relays.json', import.meta.url), 'utf8'));
  const { separateStorage = false, ...serverOptions } = options;
  let storage;
  const server = createTestServer({ loadFixtures: async () => fixtures, waitMs: 200, storageOrigin: () => storage ? `http://127.0.0.1:${storage.address().port}` : undefined, ...serverOptions });
  const ready = [once(server, 'listening')]; server.listen(0, '127.0.0.1');
  if (separateStorage) { storage = createStorageServer(server); ready.push(once(storage, 'listening')); storage.listen(0, '127.0.0.1'); }
  await Promise.all(ready);
  t.after(() => Promise.all([server, storage].filter(Boolean).map(listener => new Promise(resolve => { listener.closeAllConnections(); listener.close(resolve); }))));
  const base = `http://127.0.0.1:${server.address().port}`;
  const route = relay => `${base}/v1/sdk/teams/${teamId}/relays/${relay}`;
  const post = (url, data) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Relay-Key': publishableKey }, body: JSON.stringify(data) });
  const get = url => fetch(url, { headers: { 'X-Relay-Key': publishableKey } });
  const state = async () => (await fetch(base + '/_test/submissions')).json();
  return { base, route, post, get, state, fixtures };
}
const submission = (kind = 'data') => ({ schemaVersion: 2, submissionId: randomUUID(), invokedAt: new Date().toISOString(), kind,
  app: { id: 'test' }, sdk: { name: 'relay-test', platform: 'test', version: '0.1.0' }, device: {}, context: { synthetic: true },
  data: kind === 'diagnostic' ? { type: 'error', value: { name: 'Error', message: 'Synthetic error' }, truncated: false } : { message: '  Synthetic data  ', zero: 0, confirmed: false, value: null } });
const png = () => { const bytes = Buffer.alloc(33); bytes.set([137, 80, 78, 71, 13, 10, 26, 10]); bytes.writeUInt32BE(13, 8); bytes.write('IHDR', 12); bytes.writeUInt32BE(1, 16); bytes.writeUInt32BE(1, 20); return bytes; };
const screenshot = { mimeType: 'image/png', width: 1, height: 1, byteSize: 33 };
const uploadLimits = { maxFiles: 10, maxFileBytes: 3 * 1024 * 1024, maxTotalFileBytes: 3 * 1024 * 1024 };
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function metadata(value = submission()) {
  const { data, attachments, ...result } = value;
  return result;
}
function formData(value) {
  const form = new FormData();
  if (value === undefined) form.append('_relay_key', publishableKey);
  else form.append('_relay_metadata', JSON.stringify(metadata(value)));
  return form;
}
async function postForm(url, form, sdk = false, options = {}) {
  const headers = new Headers(options.headers ?? (sdk ? { 'X-Relay-Key': publishableKey } : {}));
  let body = form;
  // Node's encoder omits filename for empty names. Emit the browser's explicit
  // filename="" only for these fixtures; ordinary named files use native fetch.
  if (form instanceof FormData && [...form.values()].some(value => value instanceof File && value.name === '')) {
    const boundary = 'relay-test-' + randomUUID(); const chunks = [];
    const quoted = value => value.replace(/\r/g, '%0D').replace(/\n/g, '%0A').replace(/"/g, '%22');
    for (const [name, value] of form) {
      let header = `--${boundary}\r\nContent-Disposition: form-data; name="${quoted(name)}"`;
      if (typeof value === 'string') {
        chunks.push(Buffer.from(header + '\r\n\r\n'), Buffer.from(value), Buffer.from('\r\n'));
      } else {
        header += `; filename="${quoted(value.name)}"\r\nContent-Type: ${value.type || 'application/octet-stream'}\r\n\r\n`;
        chunks.push(Buffer.from(header), Buffer.from(await value.arrayBuffer()), Buffer.from('\r\n'));
      }
    }
    chunks.push(Buffer.from(`--${boundary}--\r\n`)); body = Buffer.concat(chunks);
    headers.set('Content-Type', `multipart/form-data; boundary=${boundary}`);
  }
  return fetch(url, { method: 'POST', ...options, headers, body });
}
const fileDescriptor = (field, name, mimeType, bytes) => ({ field, name, mimeType, byteSize: bytes.length, sha256: digest(bytes) });
async function upload(ticket, bytes = png(), headers = {}, mimeType = 'image/png') {
  const form = new FormData();
  for (const [key, value] of Object.entries(ticket.fields)) form.append(key, value);
  form.append('file', new Blob([bytes], { type: mimeType }), mimeType === 'video/mp4' ? 'test.mp4' : 'test.png');
  return fetch(ticket.url, { method: 'POST', body: form, headers });
}

function box(type, ...contents) {
  const payload = Buffer.concat(contents); const header = Buffer.alloc(8);
  header.writeUInt32BE(payload.length + 8); header.write(type, 4, 4, 'ascii');
  return Buffer.concat([header, payload]);
}
function mp4({ width = 320, height = 480, durationMs = 1000, timescale = 1000, brand = 'isom',
  handler = 'vide', sampleEntry = 'avc1', audio = false, includeMdat = true, fragmented = false,
  avcConfiguration = Buffer.from([1, 66, 0, 30, 255, 225, 0, 4, 0x67, 66, 0, 30, 1, 0, 2, 0x68, 0xce]) } = {}) {
  const track = type => {
    const tkhd = Buffer.alloc(84); tkhd.writeUInt32BE(1, 12); tkhd.writeUInt32BE(width * 65536, 76); tkhd.writeUInt32BE(height * 65536, 80);
    const mdhd = Buffer.alloc(24); mdhd.writeUInt32BE(timescale, 12); mdhd.writeUInt32BE(fragmented ? 0 : durationMs, 16);
    const hdlr = Buffer.alloc(24); hdlr.write(type, 8, 4, 'ascii');
    const entry = Buffer.alloc(78); entry.writeUInt16BE(1, 6); entry.writeUInt16BE(width, 24); entry.writeUInt16BE(height, 26);
    entry.writeUInt32BE(0x00480000, 28); entry.writeUInt32BE(0x00480000, 32); entry.writeUInt16BE(1, 40);
    entry.writeUInt16BE(24, 74); entry.writeUInt16BE(0xffff, 76);
    const stsd = Buffer.alloc(8); stsd.writeUInt32BE(1, 4);
    const sample = box(sampleEntry, entry, box('avcC', avcConfiguration));
    return box('trak', box('tkhd', tkhd), box('mdia', box('mdhd', mdhd), box('hdlr', hdlr), box('minf', box('stbl', box('stsd', stsd, sample)))));
  };
  const minorVersion = Buffer.alloc(4);
  const tfhd = Buffer.alloc(12); tfhd.writeUIntBE(8, 1, 3); tfhd.writeUInt32BE(1, 4); tfhd.writeUInt32BE(durationMs, 8);
  const tfdt = Buffer.alloc(8); tfdt.writeUInt32BE(5000, 4);
  const trun = Buffer.alloc(8); trun.writeUInt32BE(1, 4);
  return Buffer.concat([box('ftyp', Buffer.from(brand), minorVersion, Buffer.from(brand)),
    box('moov', track(handler), ...(audio ? [track('soun')] : [])),
    ...(fragmented ? [box('moof', box('traf', box('tfhd', tfhd), box('tfdt', tfdt), box('trun', trun)))] : []),
    ...(includeMdat ? [box('mdat', Buffer.from([0, 0, 0, 2, 0x65, 0x88]))] : [])]);
}
const videoDescriptor = (bytes = mp4(), changes = {}) => ({ mimeType: 'video/mp4', byteSize: bytes.length,
  width: 320, height: 480, durationMs: 1000, startedBeforeEventMs: 1000, endedBeforeEventMs: 0, ...changes });
const replayBody = (value, video = videoDescriptor()) => ({ protocolVersion: 1, submissionId: value.submissionId, video });
const replayComplete = () => ({});
const uploadReplay = (record, bytes = mp4(), headers = {}) => upload(record.upload, bytes, headers, 'video/mp4');

for (const multipart of [false, true]) test(`HTML ${multipart ? 'multipart' : 'URL-encoded'} accepts exact strings and repeated names without SDK metadata`, async t => {
  const { route, state } = await fixture(t);
  const form = multipart ? new FormData() : new URLSearchParams();
  for (const [key, value] of [['_relay_key', publishableKey], ['name', '  Person नमस्ते  '], ['interest', 'one'], ['interest', 'two'], ['empty', ''], ['count', '0'], ['flag', 'false'], ['nested[value]', 'literal'], ['__proto__', 'safe'], ['_relay_private', 'excluded']]) form.append(key, value);
  const response = await fetch(route('contact'), { method: 'POST', body: form, headers: { Origin: 'http://127.0.0.1:4174' } });
  assert.equal(response.status, 200); assert.equal(response.headers.get('location'), null);
  assert.match(response.headers.get('content-type'), /application\/json/);
  const { receipt } = await response.json(); assert.ok(receipt.id); assert.ok(receipt.submissionId); assert.ok(receipt.receivedAt);
  const { submissions } = await state();
  assert.equal(submissions[0].source, 'html');
  assert.equal(submissions[0].encoding, multipart ? 'multipart' : 'urlencoded');
  assert.deepEqual(submissions[0].submission.data, { name: '  Person नमस्ते  ', interest: ['one', 'two'], empty: '', count: '0', flag: 'false', 'nested[value]': 'literal', ['__proto__']: 'safe' });
  for (const key of ['sdk', 'app', 'device', 'screenshot']) assert.equal(submissions[0].submission[key], undefined);
});

test('HTML keys are required and duplicate or conflicting credentials fail', async t => {
  const { route, state } = await fixture(t);
  const url = route('contact');
  const post = (body, headers) => fetch(url, { method: 'POST', body, headers });
  assert.equal((await post(new URLSearchParams({ message: 'test' }))).status, 401);
  assert.equal((await post(new URLSearchParams({ _relay_key: 'wrong' }))).status, 401);
  assert.equal((await post(new URLSearchParams([['_relay_key', publishableKey], ['_relay_key', publishableKey]]))).status, 400);
  assert.equal((await post(new URLSearchParams({ _relay_key: publishableKey }), { 'X-Relay-Key': 'other' })).status, 400);
  const duplicate = formData(); duplicate.append('_relay_key', publishableKey);
  assert.equal((await post(duplicate)).status, 400);
  const invalidFileKey = new FormData(); invalidFileKey.append('_relay_key', new Blob(['content']), 'key.txt');
  assert.equal((await post(invalidFileKey)).status, 400);
  assert.equal((await state()).submissions.length, 0);
});

test('HTML validates relay state and each POST receives a new ID', async t => {
  const { route, fixtures } = await fixture(t);
  const send = id => fetch(route(id), { method: 'POST', body: new URLSearchParams({ _relay_key: publishableKey, message: 'same' }) });
  assert.equal((await send('disabled')).status, 403);
  assert.equal((await send('missing')).status, 404);
  const a = await (await send('contact')).json(); const b = await (await send('contact')).json();
  assert.notEqual(a.receipt.submissionId, b.receipt.submissionId);
  for (const policy of [{ enabled: 'true' }, { enabled: 1 }, { screenshotEnabled: 'false' }, { screenshotEnabled: null }]) {
    fixtures.contact = policy;
    assert.equal((await send('contact')).status, 403);
  }
});

test('relay GET is unsupported and local policy is enforced on POST', async t => {
  const { get, post, route, fixtures } = await fixture(t);
  for (const id of Object.keys(fixtures)) assert.equal((await get(route(id))).status, 405);
  fixtures.contact.enabled = false;
  assert.equal((await get(route('contact'))).status, 405);
  assert.equal((await post(route('contact'), submission())).status, 403);
});

test('wrong keys, teams and relays fail', async t => {
  const { get, post, route } = await fixture(t);
  assert.equal((await fetch(route('contact'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(submission()) })).status, 401);
  assert.equal((await fetch(route('contact'), { method: 'POST', headers: { 'X-Relay-Key': 'wrong', 'Content-Type': 'application/json' }, body: JSON.stringify(submission()) })).status, 401);
  for (const id of ['missing', 'constructor', 'toString', '__proto__']) {
    assert.equal((await get(route(id))).status, 404);
    assert.equal((await post(route(id), submission())).status, 404);
  }
  assert.equal((await get(route('contact').replace(teamId, 'other'))).status, 404);
  assert.equal((await post(route('disabled'), submission())).status, 403);
});

test('team and relay path components decode once and malformed encoding fails', async t => {
  const { base, get, post, fixtures, state } = await fixture(t);
  fixtures['sales/support café'] = {};
  fixtures['literal%2Fname'] = {};
  for (const id of ['sales/support café', 'literal%2Fname']) {
    const url = `${base}/v1/sdk/teams/%6cocal-team/relays/${encodeURIComponent(id)}`;
    assert.equal((await get(url)).status, 405);
    assert.equal((await post(url, submission())).status, 200);
  }
  assert.deepEqual((await state()).submissions.map(value => value.relayId), ['sales/support café', 'literal%2Fname']);
  for (const path of ['/teams/%ZZ/relays/contact', '/teams/local-team/relays/%ZZ']) {
    assert.equal((await get(base + '/v1/sdk' + path)).status, 400);
  }
});

test('CORS permits the browser and Expo Web hosts without credentials', async t => {
  const { base } = await fixture(t);
  for (const origin of ['http://127.0.0.1:4174', 'http://localhost:8081']) {
    const response = await fetch(base + '/health', { method: 'OPTIONS', headers: { Origin: origin } });
    assert.equal(response.status, 204); assert.equal(response.headers.get('access-control-allow-origin'), origin);
    assert.equal(response.headers.get('access-control-allow-credentials'), null);
    assert.match(response.headers.get('access-control-allow-headers'), /X-Relay-Key/);
  }
  assert.equal((await fetch(base + '/_test/submissions', { headers: { Origin: 'https://unrelated.example' } })).status, 403);
});

test('retries return the first receipt without replacing content or crossing relays', async t => {
  const { post, route, state } = await fixture(t); const original = submission();
  const first = await (await post(route('contact'), original)).json();
  assert.equal(first.receipt.submissionId, original.submissionId);
  assert.deepEqual(await (await post(route('contact'), { ...original, data: 'changed' })).json(), first);
  assert.equal((await post(route('diagnostic'), original)).status, 409);
  const accepted = await state(); assert.equal(accepted.submissions.length, 1); assert.deepEqual(accepted.submissions[0].submission.data, original.data);
});

test('concurrent duplicates accept one immutable submission', async t => {
  const { post, route, state } = await fixture(t); const value = submission();
  const responses = await Promise.all(Array.from({ length: 4 }, () => post(route('contact'), value).then(response => response.json())));
  assert.ok(responses.every(response => response.receipt.id === responses[0].receipt.id));
  assert.equal((await state()).submissions.length, 1);
});

test('delayed acceptance cannot return a receipt from another relay', async t => {
  const { post, route, state } = await fixture(t); const value = submission();
  const pending = post(route('wait'), value);
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await state()).requests.some(entry => entry.path.endsWith('/wait') && entry.status === null)) break;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.equal((await post(route('contact'), value)).status, 200);
  assert.equal((await pending).status, 409);
  assert.equal((await state()).submissions.length, 1);
});

test('strict data preserves false, zero, null and whitespace; diagnostics remain separate', async t => {
  const { post, route, state } = await fixture(t);
  for (const data of [null, false, 0, '', [], { password: 'explicit value', nested: ['  text  ', false, null] }]) assert.equal((await post(route('no-screenshot'), { ...submission(), data })).status, 200);
  assert.equal((await post(route('diagnostic'), submission('diagnostic'))).status, 200);
  const accepted = await state(); assert.equal(accepted.submissions.at(-1).submission.kind, 'diagnostic');
  assert.equal(accepted.submissions.at(-2).submission.data.password, 'explicit value');
});

test('invalid JSON/envelopes/context and limits fail without stopping the fixture', async t => {
  const { post, route } = await fixture(t); const url = route('no-screenshot');
  for (const changed of [{ schemaVersion: 1 }, { submissionId: 'not-a-uuid' }, { kind: 'form' }, { invokedAt: 'bad' }, { context: null }, { context: [] }, { context: { large: 'x'.repeat(65 * 1024) } }, { data: 'x'.repeat(65 * 1024) }, { kind: 'diagnostic', data: { type: 'error', value: 'x'.repeat(33 * 1024), truncated: false } }]) assert.equal((await post(url, { ...submission(), ...changed })).status, 400);
  const malformed = await fetch(url, { method: 'POST', headers: { 'X-Relay-Key': publishableKey, 'Content-Type': 'application/json' }, body: '{' }); assert.equal(malformed.status, 400);
  assert.equal((await post(url, { ...submission(), data: 'x'.repeat(140 * 1024) })).status, 413);
  assert.equal((await post(url, submission())).status, 200);
});

test('HTML decoded data and total body bounds are enforced', async t => {
  const { route } = await fixture(t); const send = data => fetch(route('contact'), { method: 'POST', body: new URLSearchParams({ _relay_key: publishableKey, message: data }) });
  assert.equal((await send('x'.repeat(65 * 1024))).status, 413);
  assert.equal((await send('x'.repeat(140 * 1024))).status, 413);
  assert.equal((await send('ok')).status, 200);
});

for (const sdk of [false, true]) test(`${sdk ? 'SDK' : 'HTML'} multipart derives binary attachments and preserves mixed repeated text fields`, async t => {
  const { route, state } = await fixture(t); const value = submission();
  const form = formData(sdk ? value : undefined);
  const text = Buffer.from('  नमस्ते\nexact text  '); const image = png(); const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 0xff, 0x0d, 0x0a]);
  const expected = [fileDescriptor('documents', 'नमस्ते.txt', 'text/plain', text),
    fileDescriptor('documents', 'image.png', 'image/png', image), fileDescriptor('documents', 'sample.pdf', 'application/pdf', pdf)];
  form.append('tag', '  first  '); form.append('tag', 'second'); form.append('empty', ''); form.append('zero', '0');
  form.append('documents', 'ordinary text shares the file field');
  form.append('documents', new Blob([text], { type: 'text/plain' }), 'नमस्ते.txt');
  form.append('documents', new Blob([image], { type: 'image/png' }), 'image.png');
  form.append('documents', new Blob([pdf], { type: 'application/pdf' }), 'sample.pdf');
  const response = await postForm(route('contact'), form, sdk);
  assert.equal(response.status, 200); const { receipt } = await response.json();
  if (sdk) assert.equal(receipt.submissionId, value.submissionId);
  const accepted = (await state()).submissions[0];
  assert.equal(accepted.source, sdk ? 'sdk' : 'html'); assert.equal(accepted.encoding, 'multipart');
  assert.deepEqual(accepted.submission.data, { tag: ['  first  ', 'second'], empty: '', zero: '0', documents: 'ordinary text shares the file field' });
  assert.deepEqual(accepted.submission.attachments, expected);
  assert.equal(accepted.submission.screenshot, undefined);
  if (sdk) {
    assert.deepEqual(accepted.submission.app, value.app); assert.deepEqual(accepted.submission.context, value.context);
  } else for (const key of ['sdk', 'app', 'device', 'context']) assert.equal(accepted.submission[key], undefined);
  for (const attachment of accepted.submission.attachments) {
    assert.deepEqual(Object.keys(attachment).sort(), ['byteSize', 'field', 'mimeType', 'name', 'sha256']);
    assert.match(attachment.sha256, /^[a-f0-9]{64}$/);
  }
});

test('empty files, duplicate filenames and unknown MIME types are retained as metadata only', async t => {
  const { route, state } = await fixture(t); const form = formData(); const bytes = Buffer.from([0, 1, 255]);
  form.append('', 'empty field name');
  form.append('files', new Blob([]), '');
  form.append('files', new Blob([bytes]), 'same.bin');
  form.append('files', new Blob([bytes], { type: 'application/x-custom' }), 'same.bin');
  assert.equal((await postForm(route('contact'), form)).status, 200);
  const accepted = (await state()).submissions[0].submission;
  assert.deepEqual(accepted.data, { '': 'empty field name' });
  assert.deepEqual(accepted.attachments, [fileDescriptor('files', '', 'application/octet-stream', Buffer.alloc(0)),
    fileDescriptor('files', 'same.bin', 'application/octet-stream', bytes), fileDescriptor('files', 'same.bin', 'application/x-custom', bytes)]);
});

test('empty filenames preserve nonempty binary payloads and cannot bypass disabled file limits', async t => {
  const { route, fixtures, state } = await fixture(t);
  const bytes = Buffer.concat([Buffer.from([0, 0xff, 0xfe, 0xc3, 0x28, 0x80]),
    Buffer.from('\r\nContent-Disposition: form-data; name="pretend"; filename=""\r\n\r\ninside the binary payload\r\n'),
    Buffer.from([0, 0x81, 0xff])]);
  const form = formData(); form.append('message', 'ordinary text');
  form.append('binary', new Blob([bytes], { type: 'application/octet-stream' }), '');
  assert.equal((await postForm(route('contact'), form)).status, 200);
  const accepted = (await state()).submissions[0].submission;
  assert.deepEqual(accepted.data, { message: 'ordinary text' });
  assert.deepEqual(accepted.attachments, [fileDescriptor('binary', '', 'application/octet-stream', bytes)]);
  for (const key of Object.keys(uploadLimits)) {
    fixtures.contact.uploadLimits = { ...uploadLimits, [key]: 0 };
    const disabled = formData(submission()); disabled.append('binary', new Blob([bytes]), '');
    assert.equal((await postForm(route('contact'), disabled, true)).status, 413);
  }
  assert.equal((await state()).submissions.length, 1);
});

test('SDK multipart metadata and credentials cannot be duplicated, conflicted or used to supply data or attachment descriptors', async t => {
  const { route, state } = await fixture(t); const value = submission();
  const send = (form, options) => postForm(route('contact'), form, true, options);
  const duplicate = formData(value); duplicate.append('_relay_metadata', JSON.stringify(metadata(value)));
  assert.equal((await send(duplicate)).status, 400);
  for (const body of ['{', 'null', '[]', JSON.stringify({ ...metadata(value), kind: 'diagnostic' }),
    JSON.stringify({ ...metadata(value), data: null }), JSON.stringify({ ...metadata(value), attachments: [] })]) {
    const form = new FormData(); form.append('_relay_metadata', body);
    assert.equal((await send(form)).status, 400);
  }
  for (const reserved of ['_relay_key', '_relay_private']) {
    const form = formData(value); form.append(reserved, reserved === '_relay_key' ? publishableKey : 'reserved');
    assert.equal((await send(form)).status, 400);
  }
  const binaryMetadata = new FormData(); binaryMetadata.append('_relay_metadata', new Blob(['{}']), 'metadata.json');
  assert.equal((await send(binaryMetadata)).status, 400);
  assert.equal((await send(formData(value), { headers: { 'X-Relay-Key': 'wrong' } })).status, 401);
  assert.equal((await postForm(route('contact'), formData(value))).status, 401);
  const missingMetadata = new FormData(); missingMetadata.append('file', new Blob(['a']), 'a.txt');
  assert.equal((await send(missingMetadata)).status, 400);
  const encoded = new URLSearchParams({ _relay_metadata: JSON.stringify(metadata(value)) });
  assert.equal((await send(encoded)).status, 400);
  const tooLarge = formData({ ...value, app: { id: 'test', extra: 'x'.repeat(128 * 1024) } });
  assert.equal((await send(tooLarge)).status, 400);
  assert.equal((await state()).submissions.length, 0);
});

test('caller text cannot spoof server attachment descriptors or SDK envelope fields', async t => {
  const { route, post, state } = await fixture(t); const value = submission(); const bytes = Buffer.from('actual bytes');
  const form = formData(value);
  for (const [name, text] of [['data', 'caller data'], ['attachments', 'forged descriptor'], ['sdk', 'not an envelope'], ['app', 'not an app']]) form.append(name, text);
  form.append('file', new Blob([bytes], { type: 'text/plain' }), 'actual.txt');
  assert.equal((await postForm(route('contact'), form, true)).status, 200);
  const accepted = (await state()).submissions[0].submission;
  assert.deepEqual(accepted.data, { data: 'caller data', attachments: 'forged descriptor', sdk: 'not an envelope', app: 'not an app' });
  assert.deepEqual(accepted.app, value.app); assert.deepEqual(accepted.sdk, value.sdk);
  assert.deepEqual(accepted.attachments, [fileDescriptor('file', 'actual.txt', 'text/plain', bytes)]);
  for (const attachments of [null, [], [{ field: 'fake', name: 'fake.pdf', byteSize: 1, sha256: 'forged' }]]) {
    assert.equal((await post(route('contact'), { ...submission(), attachments })).status, 400);
  }
  assert.equal((await post(route('contact') + '/uploads', { submissionId: randomUUID(), screenshot, attachments: [] })).status, 400);
});

test('screenshot upload tickets accept JSON only, independently from file attachments', async t => {
  const { route, state } = await fixture(t); const value = { ...submission(), screenshot };
  const html = formData(); html.append('file', new Blob(['file']), 'file.txt');
  assert.equal((await postForm(route('contact') + '/uploads', html)).status, 415);
  const sdk = formData(value); sdk.append('file', new Blob(['file']), 'file.txt');
  assert.equal((await postForm(route('contact') + '/uploads', sdk, true)).status, 415);
  const encoded = new URLSearchParams({ _relay_key: publishableKey, screenshot: JSON.stringify(screenshot) });
  assert.equal((await postForm(route('contact') + '/uploads', encoded)).status, 415);
  assert.equal((await state()).submissions.length, 0);
});

test('backend limits enforce file count, individual bytes and aggregate bytes, including empty files', async t => {
  const { route, state, fixtures } = await fixture(t);
  fixtures.contact.uploadLimits = { maxFiles: 2, maxFileBytes: 4, maxTotalFileBytes: 6 };
  const send = sizes => {
    const form = formData(); for (const size of sizes) form.append('files', new Blob([Buffer.alloc(size, 0x61)]), `${size}.bin`);
    return postForm(route('contact'), form);
  };
  assert.equal((await send([3, 3])).status, 200);
  for (const sizes of [[0, 0, 0], [5], [4, 3]]) assert.equal((await send(sizes)).status, 413);
  assert.equal((await state()).submissions.length, 1);
});

test('zero backend limits disable all file parts while text-only forms still work', async t => {
  const { route, fixtures } = await fixture(t);
  for (const key of Object.keys(uploadLimits)) {
    fixtures.contact.uploadLimits = { ...uploadLimits, [key]: 0 };
    const form = formData(); form.append('file', new Blob([]), 'empty.txt');
    assert.equal((await postForm(route('contact'), form)).status, 413);
    const text = formData(); text.append('message', 'allowed');
    assert.equal((await postForm(route('contact'), text)).status, 200);
  }
});

test('present malformed backend limits fail file submissions instead of silently falling back', async t => {
  const { route, fixtures, state } = await fixture(t);
  for (const limits of [null, {}, { maxFiles: 1, maxFileBytes: 1 }, { ...uploadLimits, maxFiles: '10' },
    { ...uploadLimits, maxFileBytes: -1 }, { ...uploadLimits, maxTotalFileBytes: 1.5 }]) {
    fixtures.contact.uploadLimits = limits;
    const form = formData(); form.append('file', new Blob(['a']), 'a.txt');
    assert.equal((await postForm(route('contact'), form)).status, 400);
  }
  assert.equal((await state()).submissions.length, 0);
});

test('omitted backend limits fall back to ten files and three MiB without treating omission as zero', async t => {
  const { route, fixtures, state } = await fixture(t);
  delete fixtures.contact.uploadLimits;
  const valid = formData(); valid.append('file', new Blob(['allowed']), 'allowed.txt');
  assert.equal((await postForm(route('contact'), valid)).status, 200);
  const tooMany = formData(); for (let index = 0; index < 11; index++) tooMany.append('file', new Blob([]), '');
  assert.equal((await postForm(route('contact'), tooMany)).status, 413);
  const tooLarge = formData(); tooLarge.append('file', new Blob([Buffer.alloc(3 * 1024 * 1024 + 1)]), 'large.bin');
  assert.equal((await postForm(route('contact'), tooLarge)).status, 413);
  assert.equal((await state()).submissions.length, 1);
});

test('a configured file above three MiB is accepted without a hardcoded SDK cap', async t => {
  const { route, fixtures, state } = await fixture(t); const bytes = Buffer.alloc(3 * 1024 * 1024 + 1, 0x5a);
  fixtures.contact.uploadLimits = { maxFiles: 1, maxFileBytes: bytes.length, maxTotalFileBytes: bytes.length };
  const form = formData(submission()); form.append('large', new Blob([bytes], { type: 'application/octet-stream' }), 'large.bin');
  assert.equal((await postForm(route('contact'), form, true)).status, 200);
  assert.deepEqual((await state()).submissions[0].submission.attachments, [fileDescriptor('large', 'large.bin', 'application/octet-stream', bytes)]);
});

test('field names, filenames and MIME types use UTF-8 byte bounds', async t => {
  const { route, state } = await fixture(t);
  const name = 'é'.repeat(64); const filename = 'न'.repeat(85); const mimeType = 'application/' + 'x'.repeat(115);
  const valid = formData(); valid.append(name, ''); valid.append('file', new Blob(['a'], { type: mimeType }), filename);
  assert.equal((await postForm(route('contact'), valid)).status, 200);
  assert.deepEqual((await state()).submissions[0].submission.attachments, [fileDescriptor('file', filename, mimeType, Buffer.from('a'))]);
  for (const [field, file, mime] of [['é'.repeat(65), 'valid', 'text/plain'], ['file', 'न'.repeat(86), 'text/plain'], ['file', 'valid', mimeType + 'x']]) {
    const form = formData(); form.append(field, new Blob(['a'], { type: mime }), file);
    assert.equal((await postForm(route('contact'), form)).status, 400);
  }
});

test('decoded field names reject CR, LF and NUL rather than retaining control characters', async t => {
  const { route, state } = await fixture(t);
  for (const name of ['bad\rname', 'bad\nname', 'bad\0name']) {
    const form = new URLSearchParams({ _relay_key: publishableKey }); form.append(name, 'value');
    assert.equal((await postForm(route('contact'), form)).status, 400);
  }
  assert.equal((await state()).submissions.length, 0);
});

test('React Native percent-encoded filenames decode once before their UTF-8 bound is checked', async t => {
  const { route, state } = await fixture(t); const original = 'न'.repeat(85);
  const form = formData({ ...submission(), sdk: { name: 'relay-react-native', platform: 'react-native', version: '0.1.0' } });
  form.append('files', new Blob(['a']), encodeURIComponent(original));
  form.append('files', new Blob(['b']), encodeURIComponent('literal%2Fname.txt'));
  assert.equal((await postForm(route('contact'), form, true)).status, 200);
  assert.deepEqual((await state()).submissions[0].submission.attachments.map(file => file.name), [original, 'literal%2Fname.txt']);
  for (const filename of ['%ZZ', '%0Aunsafe.txt', '%00unsafe.txt', '%0Dunsafe.txt', '%41'.repeat(256)]) {
    const invalid = formData({ ...submission(), sdk: { name: 'relay-react-native', platform: 'react-native', version: '0.1.0' } });
    invalid.append('file', new Blob(['a']), filename);
    assert.equal((await postForm(route('contact'), invalid, true)).status, 400);
  }
  const html = formData(); html.append('file', new Blob(['a']), 'literal%2Fname.txt');
  assert.equal((await postForm(route('contact'), html)).status, 200);
  assert.equal((await state()).submissions.at(-1).submission.attachments[0].name, 'literal%2Fname.txt');
});

for (const multipart of [false, true]) test(`${multipart ? 'multipart' : 'URL-encoded'} text bounds count UTF-8 names and values, not SDK transport fields`, async t => {
  const { route, state } = await fixture(t);
  const valid = multipart ? formData(submission()) : new URLSearchParams({ _relay_key: publishableKey });
  valid.append('x', 'é'.repeat(10_000) + 'a'.repeat(45_535));
  assert.equal((await postForm(route('contact'), valid, multipart)).status, 200);
  const invalid = multipart ? formData(submission()) : new URLSearchParams({ _relay_key: publishableKey });
  invalid.append('x', 'é'.repeat(10_000) + 'a'.repeat(45_536));
  assert.equal((await postForm(route('contact'), invalid, multipart)).status, 413);
  assert.equal((await state()).submissions.length, 1);
});

test('caller part count excludes SDK metadata and HTML keys but includes empty files', async t => {
  const { route, fixtures, state } = await fixture(t);
  fixtures.contact.uploadLimits = { ...uploadLimits, maxFiles: 1001 };
  const valid = formData(submission()); for (let index = 0; index < 1000; index++) valid.append('same', '');
  assert.equal((await postForm(route('contact'), valid, true)).status, 200);
  assert.equal((await state()).submissions[0].submission.data.same.length, 1000);
  const html = formData(); for (let index = 0; index < 1000; index++) html.append('same', '');
  assert.equal((await postForm(route('contact'), html)).status, 200);
  const invalid = formData(); for (let index = 0; index < 1000; index++) invalid.append('same', '');
  invalid.append('file', new Blob([]), '');
  assert.equal((await postForm(route('contact'), invalid)).status, 400);
});

test('the raw multipart body limit is configurable and independent of file byte limits', async t => {
  const { route, fixtures, state } = await fixture(t, { multipartBodyLimit: 4096 });
  fixtures.contact.uploadLimits = { maxFiles: 1, maxFileBytes: 8192, maxTotalFileBytes: 8192 };
  const large = formData(); large.append('file', new Blob([Buffer.alloc(5000)]), 'large.bin');
  const rejected = await postForm(route('contact'), large);
  assert.equal(rejected.status, 413); assert.match((await rejected.json()).error, /Request too large/);
  const small = formData(); small.append('file', new Blob([Buffer.alloc(1000)]), 'small.bin');
  assert.equal((await postForm(route('contact'), small)).status, 200);
  assert.equal((await state()).submissions.length, 1);
});

test('multipart retries preserve the first accepted data and file hashes and cannot cross relays', async t => {
  const { route, state } = await fixture(t); const value = submission();
  const firstBody = formData(value); firstBody.append('message', 'original'); firstBody.append('files', new Blob(['original']), 'original.txt');
  const first = await (await postForm(route('wait'), firstBody, true)).json();
  const changed = () => { const form = formData(value); form.append('message', 'changed'); form.append('files', new Blob(['changed']), 'changed.txt'); return form; };
  assert.deepEqual(await (await postForm(route('wait'), changed(), true)).json(), first);
  assert.equal((await postForm(route('contact'), changed(), true)).status, 409);
  const accepted = await state(); assert.equal(accepted.submissions.length, 1);
  assert.deepEqual(accepted.submissions[0].submission.data, { message: 'original' });
  assert.deepEqual(accepted.submissions[0].submission.attachments, [fileDescriptor('files', 'original.txt', 'application/octet-stream', Buffer.from('original'))]);
});

test('failed multipart acceptance may retry edited files using the original submission ID', async t => {
  const { route, state } = await fixture(t); const value = submission();
  const form = text => { const form = formData(value); form.append('message', text); form.append('file', new Blob([text]), 'data.txt'); return form; };
  assert.equal((await postForm(route('fail-once'), form('first'), true)).status, 503);
  assert.equal((await state()).submissions.length, 0);
  const acceptedResponse = await postForm(route('fail-once'), form('second'), true);
  assert.equal(acceptedResponse.status, 200); assert.equal((await acceptedResponse.json()).receipt.submissionId, value.submissionId);
  const accepted = (await state()).submissions[0]; assert.equal(accepted.attempts, 2);
  assert.deepEqual(accepted.submission.attachments, [fileDescriptor('file', 'data.txt', 'application/octet-stream', Buffer.from('second'))]);
});

test('a cancelled multipart wait does not accept files after its delay', async t => {
  const { route, state } = await fixture(t); const value = submission(); const controller = new AbortController();
  const form = formData(value); form.append('file', new Blob(['discarded']), 'discarded.txt');
  const pending = postForm(route('wait'), form, true, { signal: controller.signal });
  const cancelled = assert.rejects(pending, { name: 'AbortError' });
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await state()).requests.some(entry => entry.path.endsWith('/wait') && entry.status === null)) break;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  controller.abort(); await cancelled; await new Promise(resolve => setTimeout(resolve, 250));
  const accepted = await state(); assert.equal(accepted.submissions.length, 0);
  assert.equal(accepted.requests.find(entry => entry.path.endsWith('/wait')).status, 'cancelled');
});

test('binary upload validates metadata before acceptance and never retains image bytes', async t => {
  const { post, route, state } = await fixture(t); const value = submission();
  const ticket = await (await post(route('contact') + '/uploads', { submissionId: value.submissionId, screenshot })).json();
  assert.equal((await post(route('contact'), { ...value, screenshot, uploadId: ticket.uploadId })).status, 400);
  assert.equal((await upload(ticket)).status, 204);
  const uploadRequest = (await state()).requests.find(request => request.path === new URL(ticket.url).pathname && request.status === 204);
  assert.equal(uploadRequest.sha256, digest(png()));
  for (const extra of [{ uri: 'file:///private/image.png' }, { data: 'base64 bytes' }]) {
    assert.equal((await post(route('contact'), { ...value, screenshot: { ...screenshot, ...extra }, uploadId: ticket.uploadId })).status, 400);
  }
  assert.equal((await post(route('contact'), { ...value, screenshot, uploadId: ticket.uploadId })).status, 200);
  const duplicate = await (await post(route('contact') + '/uploads', { submissionId: value.submissionId, screenshot })).json();
  assert.equal(duplicate.receipt.submissionId, value.submissionId); assert.equal(duplicate.url, undefined);
  const accepted = (await state()).submissions[0].submission; assert.deepEqual(accepted.screenshot, screenshot); assert.equal(accepted.uploadId, undefined);
});

test('upload tickets bind submission, relay and PNG descriptor; no key goes to storage', async t => {
  const { post, route } = await fixture(t); const value = submission();
  const ticket = await (await post(route('contact') + '/uploads', { submissionId: value.submissionId, screenshot })).json();
  const wrongPng = png(); wrongPng.writeUInt32BE(2, 16);
  assert.equal((await upload(ticket, wrongPng)).status, 400);
  const invalidHeader = png(); invalidHeader.writeUInt32BE(12, 8);
  assert.equal((await upload(ticket, invalidHeader)).status, 400);
  assert.equal((await upload(ticket, png(), { 'X-Relay-Key': publishableKey })).status, 400);
  assert.equal((await upload(ticket)).status, 204);
  assert.equal((await post(route('contact'), { ...submission(), screenshot, uploadId: ticket.uploadId })).status, 400);
  assert.equal((await post(route('diagnostic'), { ...value, screenshot, uploadId: ticket.uploadId })).status, 400);
  assert.equal((await post(route('no-screenshot') + '/uploads', { submissionId: value.submissionId, screenshot })).status, 400);
  assert.equal((await post(route('contact') + '/uploads', { submissionId: value.submissionId, screenshot: { ...screenshot, byteSize: 9 * 1024 * 1024 } })).status, 400);
  for (const image of [null, false, {}]) assert.equal((await post(route('contact'), { ...value, screenshot: image })).status, 400);
});

test('storage rejects missing, changed, duplicate or unexpected ticket fields', async t => {
  const { post, route } = await fixture(t);
  const ticket = await (await post(route('contact') + '/uploads', { submissionId: randomUUID(), screenshot })).json();
  for (const fields of [{}, { key: 'wrong' }]) assert.equal((await upload({ ...ticket, fields })).status, 400);
  for (const extra of ['key', 'file', '_relay_key']) {
    const form = new FormData(); form.append('key', ticket.fields.key);
    form.append('file', new Blob([png()], { type: 'image/png' }), 'test.png');
    form.append(extra, extra === 'file' ? new Blob([png()], { type: 'image/png' }) : ticket.fields.key);
    assert.equal((await fetch(ticket.url, { method: 'POST', body: form })).status, 400);
  }
  assert.equal((await upload(ticket)).status, 204);
});

test('failure retains a retry ID and succeeds on the second attempt', async t => {
  const { post, route, state } = await fixture(t); const value = submission('diagnostic');
  assert.equal((await post(route('fail-once'), value)).status, 503);
  assert.equal((await post(route('fail-once'), value)).status, 200);
  assert.equal((await state()).submissions[0].attempts, 2);
});

test('a waiting request can be canceled while another relay submits', async t => {
  const { route, post, state } = await fixture(t); const controller = new AbortController();
  const cancelledSubmission = submission();
  const pending = fetch(route('wait'), { method: 'POST', headers: { 'X-Relay-Key': publishableKey, 'Content-Type': 'application/json' }, body: JSON.stringify(cancelledSubmission), signal: controller.signal });
  const cancelled = assert.rejects(pending, { name: 'AbortError' });
  for (let attempt = 0; attempt < 100; attempt++) { if ((await state()).requests.some(value => value.path.endsWith('/wait') && value.status === null)) break; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.equal((await post(route('contact'), submission())).status, 200);
  controller.abort(); await cancelled;
  await new Promise(resolve => setTimeout(resolve, 250));
  const accepted = await state();
  assert.equal(accepted.submissions.length, 1);
  assert.ok(accepted.submissions.every(value => value.receipt.submissionId !== cancelledSubmission.submissionId));
  assert.equal(accepted.requests.find(value => value.path.endsWith('/wait')).status, 'cancelled');
});

test('upload failure cannot finalize; reset clears local state', async t => {
  const { post, route, base, state } = await fixture(t); const value = submission();
  const ticket = await (await post(route('upload-fail') + '/uploads', { submissionId: value.submissionId, screenshot })).json();
  assert.equal((await upload(ticket)).status, 503);
  assert.equal((await post(route('upload-fail'), { ...value, screenshot, uploadId: ticket.uploadId })).status, 400);
  assert.equal((await post(base + '/_test/reset', {})).status, 200); assert.equal((await state()).submissions.length, 0);
});

test('replays require an accepted SDK event in the same team and relay', async t => {
  const { post, route, state } = await fixture(t); const value = submission(); const url = route('contact') + '/replays';
  assert.equal((await post(url, replayBody(value))).status, 404);
  const accepted = await (await post(route('contact'), value)).json();
  assert.equal(accepted.receipt.submissionId, value.submissionId);
  assert.equal((await post(route('diagnostic') + '/replays', replayBody(value))).status, 409);
  assert.equal((await post(url.replace(teamId, 'other'), replayBody(value))).status, 404);
  for (const headers of [{}, { 'X-Relay-Key': 'wrong' }]) {
    assert.equal((await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(replayBody(value)) })).status, 401);
  }
  const html = await (await fetch(route('contact'), { method: 'POST', body: new URLSearchParams({ _relay_key: publishableKey, message: 'HTML' }) })).json();
  assert.equal((await post(url, { protocolVersion: 1, submissionId: html.receipt.submissionId, omitted: 'capture-unavailable' })).status, 400);
  assert.equal((await state()).replays.length, 0);
});

test('replay routes accept authenticated JSON POSTs only', async t => {
  const { post, get, route } = await fixture(t); const value = submission(); const url = route('contact') + '/replays';
  assert.equal((await post(route('contact'), value)).status, 200);
  assert.equal((await get(url)).status, 405);
  const html = formData(); html.append('submissionId', value.submissionId); html.append('omitted', 'capture-unavailable');
  assert.equal((await postForm(url, html, false, { headers: { 'X-Relay-Key': publishableKey } })).status, 415);
  const sdk = formData(value); sdk.append('video', new Blob([mp4()], { type: 'video/mp4' }), 'clip.mp4');
  assert.equal((await postForm(url, sdk, true)).status, 415);
  const encoded = new URLSearchParams({ _relay_key: publishableKey, submissionId: value.submissionId, omitted: 'capture-unavailable' });
  assert.equal((await postForm(url, encoded, false, { headers: { 'X-Relay-Key': publishableKey } })).status, 415);
  const malformed = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Relay-Key': publishableKey }, body: '{' });
  assert.equal(malformed.status, 400);
});

test('replay descriptor validation enforces the fixed video and historical-window bounds', async t => {
  const { post, route, state } = await fixture(t); const value = submission(); const url = route('contact') + '/replays';
  assert.equal((await post(route('contact'), value)).status, 200);
  const invalidVideos = [null, false, {},
    { mimeType: 'video/webm' }, { byteSize: 0 }, { byteSize: 2 * 1024 * 1024 + 1 }, { byteSize: 1.5 },
    { width: 0 }, { width: 721 }, { width: 320.5 }, { height: 0 }, { height: 721 }, { height: '480' },
    { durationMs: 0 }, { durationMs: 10001 }, { durationMs: 1000.5 },
    { startedBeforeEventMs: -1 }, { startedBeforeEventMs: 10001 }, { startedBeforeEventMs: 1000.5 },
    { endedBeforeEventMs: -1 }, { endedBeforeEventMs: 10001 }, { endedBeforeEventMs: 0.5 },
    { startedBeforeEventMs: 0, endedBeforeEventMs: 1000 }, { startedBeforeEventMs: 2000 },
    { startedBeforeEventMs: 1002 }, { endedBeforeEventMs: 2 },
    { uri: 'file:///private/clip.mp4' }, { data: 'base64 bytes' }];
  for (const changed of invalidVideos) {
    const video = changed === null || changed === false || Object.keys(changed).length === 0 ? changed : videoDescriptor(mp4(), changed);
    assert.equal((await post(url, replayBody(value, video))).status, 400, JSON.stringify(changed));
  }
  for (const body of [null, [], {}, { ...replayBody(value), protocolVersion: 2 },
    { ...replayBody(value), submissionId: 'not-a-uuid' }, { ...replayBody(value), omitted: 'capture-unavailable' },
    { protocolVersion: 1, submissionId: value.submissionId },
    ...['', null, false, 1].map(omitted => ({ protocolVersion: 1, submissionId: value.submissionId, omitted }))]) {
    assert.equal((await post(url, body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await state()).replays.length, 0);
  const boundary = videoDescriptor(mp4(), { width: 720, height: 720, byteSize: 2 * 1024 * 1024,
    durationMs: 10000, startedBeforeEventMs: 10000, endedBeforeEventMs: 0 });
  const pending = await post(url, replayBody(value, boundary));
  assert.equal(pending.status, 200); assert.equal((await pending.json()).status, 'pending');
});

test('replay offset arithmetic tolerates one millisecond of independent integer rounding', async t => {
  const { post, route } = await fixture(t);
  for (const changes of [{ startedBeforeEventMs: 1001 }, { endedBeforeEventMs: 1 }]) {
    const value = submission();
    assert.equal((await post(route('contact'), value)).status, 200);
    const response = await post(route('contact') + '/replays', replayBody(value, videoDescriptor(mp4(), changes)));
    assert.equal(response.status, 200); const pending = await response.json();
    assert.equal((await uploadReplay(pending)).status, 204);
    assert.equal((await post(route('contact') + '/replays/' + pending.id + '/complete', {})).status, 200);
  }
});

test('a replay completes only after verified MP4 upload and leaves the accepted event unchanged', async t => {
  const { post, route, state } = await fixture(t); const value = submission(); const bytes = mp4(); const video = videoDescriptor(bytes);
  const accepted = await (await post(route('contact'), value)).json();
  const before = (await state()).submissions[0];
  const pendingResponse = await post(route('contact') + '/replays', replayBody(value, video));
  assert.equal(pendingResponse.status, 200); const pending = await pendingResponse.json();
  assert.equal(pending.status, 'pending'); assert.match(pending.id, /^[0-9a-f-]{36}$/i);
  assert.deepEqual(pending.upload.fields, { key: pending.id });
  const completeURL = route('contact') + '/replays/' + pending.id + '/complete';
  assert.equal((await post(completeURL, replayComplete(value))).status, 400);
  assert.equal((await uploadReplay(pending, bytes)).status, 204);
  const changedBytes = Buffer.from(bytes); changedBytes[changedBytes.length - 1] ^= 1;
  assert.equal((await uploadReplay(pending, changedBytes)).status, 409);
  assert.equal((await state()).replays[0].sha256, digest(bytes));
  assert.equal((await uploadReplay(pending, bytes)).status, 204);
  const completeResponse = await post(completeURL, replayComplete(value));
  assert.equal(completeResponse.status, 200); const ready = await completeResponse.json();
  assert.equal(ready.id, pending.id); assert.equal(ready.status, 'ready'); assert.equal(ready.upload, undefined);
  assert.deepEqual(await (await post(completeURL, replayComplete(value))).json(), ready);
  assert.deepEqual(await (await post(route('contact') + '/replays', replayBody(value, { ...video, width: 321 }))).json(), ready);
  assert.deepEqual(await (await post(route('contact') + '/replays', { protocolVersion: 1, submissionId: value.submissionId, omitted: 'upload-failed' })).json(), ready);
  assert.deepEqual(await (await post(route('contact'), { ...value, data: 'changed after replay' })).json(), accepted);
  const inspected = await state(); assert.deepEqual(inspected.submissions[0], before);
  assert.equal(inspected.replays.length, 1); const replay = inspected.replays[0];
  assert.equal(replay.id, pending.id); assert.equal(replay.submissionId, value.submissionId); assert.equal(replay.relayId, 'contact');
  assert.equal(replay.status, 'ready'); assert.deepEqual(replay.video, video); assert.equal(replay.sha256, digest(bytes));
  for (const key of ['bytes', 'file', 'data', 'base64', 'upload']) assert.equal(replay[key], undefined);
  assert.equal(JSON.stringify(replay).includes(bytes.toString('base64')), false);
});

test('pending replay retries preserve one descriptor and omission cannot erase its lease', async t => {
  const { post, route, state } = await fixture(t); const value = submission(); const url = route('contact') + '/replays';
  assert.equal((await post(route('contact'), value)).status, 200);
  const pending = await (await post(url, replayBody(value))).json();
  assert.deepEqual(await (await post(url, replayBody(value))).json(), pending);
  assert.deepEqual(await (await post(url, { protocolVersion: 1, submissionId: value.submissionId, omitted: 'local-lease-expired' })).json(), { id: pending.id, status: 'pending' });
  assert.equal((await post(url, replayBody(value, videoDescriptor(mp4(), { width: 321 })))).status, 409);
  assert.equal((await state()).replays.length, 1);
  assert.equal((await uploadReplay(pending)).status, 204);
  assert.equal((await post(url + '/' + pending.id + '/complete', replayComplete(value))).status, 200);
});

test('concurrent replay retries create exactly one upload lease', async t => {
  const { post, route, state } = await fixture(t); const value = submission();
  assert.equal((await post(route('contact'), value)).status, 200);
  const records = await Promise.all(Array.from({ length: 4 }, () => post(route('contact') + '/replays', replayBody(value)).then(response => response.json())));
  assert.ok(records.every(record => record.id === records[0].id && record.status === 'pending'));
  assert.equal((await state()).replays.length, 1);
});

test('an omitted replay is terminal and preserves its first reason', async t => {
  const { post, route, state } = await fixture(t); const value = submission(); const url = route('contact') + '/replays';
  const accepted = await (await post(route('contact'), value)).json();
  const response = await post(url, { protocolVersion: 1, submissionId: value.submissionId, omitted: 'capture-unavailable' });
  assert.equal(response.status, 200); const omitted = await response.json();
  assert.equal(omitted.status, 'omitted'); assert.equal(omitted.reason, 'capture-unavailable'); assert.ok(omitted.id); assert.equal(omitted.upload, undefined);
  assert.deepEqual(await (await post(url, { protocolVersion: 1, submissionId: value.submissionId, omitted: 'different-reason' })).json(), omitted);
  assert.deepEqual(await (await post(url, replayBody(value))).json(), omitted);
  assert.deepEqual(await (await post(route('contact'), value)).json(), accepted);
  const replay = (await state()).replays[0];
  assert.equal(replay.status, 'omitted'); assert.equal(replay.reason, 'capture-unavailable'); assert.equal(replay.video, undefined); assert.equal(replay.sha256, undefined);
});

test('replay completion is scoped by its route and requires an empty JSON object', async t => {
  const { post, get, route } = await fixture(t); const value = submission();
  assert.equal((await post(route('contact'), value)).status, 200);
  const pending = await (await post(route('contact') + '/replays', replayBody(value))).json();
  const url = route('contact') + '/replays/' + pending.id + '/complete';
  assert.equal((await get(url)).status, 405);
  assert.equal((await post(route('diagnostic') + '/replays/' + pending.id + '/complete', replayComplete(value))).status, 409);
  assert.equal((await post(url.replace(teamId, 'other'), replayComplete(value))).status, 404);
  assert.equal((await post(route('contact') + '/replays/' + randomUUID() + '/complete', replayComplete(value))).status, 404);
  assert.equal((await uploadReplay(pending)).status, 204);
  for (const body of [null, [], false, 0, '', { submissionId: value.submissionId }, { protocolVersion: 1 },
    { protocolVersion: 1, submissionId: value.submissionId }, { extra: 'unexpected' }]) {
    assert.equal((await post(url, body)).status, 400);
  }
  assert.equal((await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(replayComplete(value)) })).status, 401);
  assert.equal((await postForm(url, new URLSearchParams({ _relay_key: publishableKey, submissionId: value.submissionId }), false, { headers: { 'X-Relay-Key': publishableKey } })).status, 415);
  const completed = await post(url, replayComplete());
  assert.equal(completed.status, 200); assert.equal((await completed.json()).status, 'ready');
});

test('replay storage enforces ticket fields, MP4 MIME type and omission of the relay key', async t => {
  const { post, route } = await fixture(t); const value = submission();
  assert.equal((await post(route('contact'), value)).status, 200);
  const pending = await (await post(route('contact') + '/replays', replayBody(value))).json();
  for (const fields of [{}, { key: 'wrong' }]) assert.equal((await uploadReplay({ ...pending, upload: { ...pending.upload, fields } })).status, 400);
  assert.equal((await uploadReplay(pending, mp4(), { 'X-Relay-Key': publishableKey })).status, 400);
  assert.equal((await upload(pending.upload, mp4(), {}, 'application/octet-stream')).status, 400);
  for (const extra of ['key', 'file', '_relay_key']) {
    const form = new FormData(); form.append('key', pending.id); form.append('file', new Blob([mp4()], { type: 'video/mp4' }), 'clip.mp4');
    form.append(extra, extra === 'file' ? new Blob([mp4()], { type: 'video/mp4' }) : pending.id);
    assert.equal((await fetch(pending.upload.url, { method: 'POST', body: form })).status, 400);
  }
  assert.equal((await uploadReplay(pending)).status, 204);
});

test('replay storage rejects malformed, audio, unsupported and descriptor-mismatched MP4 data', async t => {
  const { post, route, state } = await fixture(t); const valid = mp4();
  const invalidNALLength = Buffer.from(valid); invalidNALLength.writeUInt32BE(100, invalidNALLength.length - 6);
  const noVideoNAL = Buffer.from(valid); noVideoNAL[noVideoNAL.length - 2] = 0x67;
  const cases = [
    ['not MP4', png()], ['truncated box', valid.subarray(0, -1)], ['unsupported brand', mp4({ brand: 'zzzz' })],
    ['audio track', mp4({ audio: true })], ['audio only', mp4({ handler: 'soun' })], ['unsupported codec', mp4({ sampleEntry: 'hvc1' })],
    ['missing mdat', mp4({ includeMdat: false })], ['empty mdat', Buffer.concat([mp4({ includeMdat: false }), box('mdat')])],
    ['bad avcC version', mp4({ avcConfiguration: Buffer.from([0, 66, 0, 30, 255, 225, 0, 4, 0x67, 66, 0, 30, 1, 0, 2, 0x68, 0xce]) })],
    ['truncated SPS', mp4({ avcConfiguration: Buffer.from([1, 66, 0, 30, 255, 225, 255, 255, 0x67]) })],
    ['bad NAL length', invalidNALLength], ['no video NAL', noVideoNAL],
    ['width mismatch', mp4({ width: 321 })], ['height mismatch', mp4({ height: 481 })],
    ['duration mismatch', mp4({ durationMs: 2000 })], ['zero timescale', mp4({ timescale: 0 })],
  ];
  for (const [label, bytes] of cases) {
    const value = submission(); assert.equal((await post(route('contact'), value)).status, 200);
    const pending = await (await post(route('contact') + '/replays', replayBody(value, videoDescriptor(bytes)))).json();
    assert.equal((await uploadReplay(pending, bytes)).status, 400, label);
    assert.equal((await post(route('contact') + '/replays/' + pending.id + '/complete', replayComplete(value))).status, 400, label);
  }
  assert.equal((await state()).submissions.length, cases.length);
  assert.ok((await state()).replays.every(replay => replay.status === 'pending' && replay.sha256 === undefined));
});

test('replay storage verifies the declared byte count before completion', async t => {
  const { post, route } = await fixture(t); const value = submission(); const bytes = mp4();
  assert.equal((await post(route('contact'), value)).status, 200);
  const pending = await (await post(route('contact') + '/replays', replayBody(value, videoDescriptor(bytes, { byteSize: bytes.length + 1 })))).json();
  assert.equal((await uploadReplay(pending, bytes)).status, 400);
  assert.equal((await post(route('contact') + '/replays/' + pending.id + '/complete', replayComplete(value))).status, 400);
});

test('supported ISO BMFF brands and AVC sample entries can complete', async t => {
  const { post, route } = await fixture(t);
  for (const brand of ['isom', 'iso2', 'mp41', 'mp42', 'avc1']) {
    const value = submission(); const bytes = mp4({ brand, sampleEntry: brand === 'avc1' ? 'avc3' : 'avc1' });
    assert.equal((await post(route('contact'), value)).status, 200);
    const pending = await (await post(route('contact') + '/replays', replayBody(value, videoDescriptor(bytes)))).json();
    assert.equal((await uploadReplay(pending, bytes)).status, 204, brand);
    const completed = await post(route('contact') + '/replays/' + pending.id + '/complete', replayComplete(value));
    assert.equal(completed.status, 200); assert.equal((await completed.json()).status, 'ready');
  }
});

test('fragmented MP4 uses fragment sample timing when mdhd duration is zero', async t => {
  const { post, route, state } = await fixture(t); const value = submission(); const bytes = mp4({ fragmented: true });
  assert.equal((await post(route('contact'), value)).status, 200);
  const pending = await (await post(route('contact') + '/replays', replayBody(value, videoDescriptor(bytes)))).json();
  assert.equal((await uploadReplay(pending, bytes)).status, 204);
  const completed = await post(route('contact') + '/replays/' + pending.id + '/complete', replayComplete());
  assert.equal(completed.status, 200); assert.equal((await completed.json()).status, 'ready');
  assert.equal((await state()).replays[0].sha256, digest(bytes));
});

test('actual MP4 duration cannot exceed ten seconds despite a valid rounded descriptor', async t => {
  const { post, route } = await fixture(t); const value = submission(); const bytes = mp4({ durationMs: 10001 });
  const video = videoDescriptor(bytes, { durationMs: 10000, startedBeforeEventMs: 10000, endedBeforeEventMs: 0 });
  assert.equal((await post(route('contact'), value)).status, 200);
  const pending = await (await post(route('contact') + '/replays', replayBody(value, video))).json();
  assert.equal((await uploadReplay(pending, bytes)).status, 400);
  assert.equal((await post(route('contact') + '/replays/' + pending.id + '/complete', replayComplete())).status, 400);
});

test('an expired replay upload ticket renews the same pending replay ID', async t => {
  let time = 1_000_000;
  const { post, route, state } = await fixture(t, { now: () => time, replayTicketTtlMs: 100, replayPendingTtlMs: 500 });
  const value = submission(); const url = route('contact') + '/replays';
  assert.equal((await post(route('contact'), value)).status, 200);
  const pending = await (await post(url, replayBody(value))).json();
  time += 101;
  assert.equal((await uploadReplay(pending)).status, 404);
  const renewed = await (await post(url, replayBody(value))).json();
  assert.equal(renewed.id, pending.id); assert.equal(renewed.status, 'pending'); assert.deepEqual(renewed.upload.fields, { key: pending.id });
  assert.equal((await uploadReplay(renewed)).status, 204);
  assert.equal((await post(url + '/' + pending.id + '/complete', replayComplete(value))).status, 200);
  assert.equal((await state()).replays.length, 1);
});

test('renewing a ticket does not extend the pending replay lifetime', async t => {
  let time = 1_000_000;
  const { post, route, state } = await fixture(t, { now: () => time, replayTicketTtlMs: 100, replayPendingTtlMs: 300 });
  const value = submission(); const url = route('contact') + '/replays';
  assert.equal((await post(route('contact'), value)).status, 200);
  const pending = await (await post(url, replayBody(value))).json();
  time += 101;
  assert.equal((await (await post(url, replayBody(value))).json()).id, pending.id);
  time += 200;
  const response = await post(url, replayBody(value)); assert.equal(response.status, 200);
  const expired = await response.json();
  assert.equal(expired.id, pending.id); assert.equal(expired.status, 'omitted'); assert.equal(expired.reason, 'expired'); assert.equal(expired.upload, undefined);
  assert.equal((await uploadReplay(pending)).status, 404);
  const inspected = await state(); assert.equal(inspected.replays.length, 1); assert.equal(inspected.replays[0].status, 'omitted');
  assert.equal(inspected.submissions.length, 1);
});

test('replay upload and completion failures preserve the accepted base receipt', async t => {
  const { post, route, state } = await fixture(t);
  for (const relay of ['replay-upload-fail', 'replay-complete-fail']) {
    const value = submission(); const accepted = await (await post(route(relay), value)).json();
    assert.equal(accepted.receipt.submissionId, value.submissionId);
    const pending = await (await post(route(relay) + '/replays', replayBody(value))).json();
    const uploaded = await uploadReplay(pending);
    assert.equal(uploaded.status, relay === 'replay-upload-fail' ? 503 : 204);
    const complete = await post(route(relay) + '/replays/' + pending.id + '/complete', replayComplete(value));
    assert.equal(complete.status, relay === 'replay-upload-fail' ? 400 : 503);
    assert.deepEqual(await (await post(route(relay), { ...value, data: 'retry' })).json(), accepted);
  }
  const inspected = await state(); assert.equal(inspected.submissions.length, 2); assert.equal(inspected.replays.length, 2);
  assert.ok(inspected.replays.every(replay => replay.status === 'pending'));
});

for (const expectContinue of [false, true]) test(`reused media connection disconnects once ${expectContinue ? 'before 100 Continue' : 'without Expect'} and accepts the original retry bytes`, async t => {
  const { post, route, state } = await fixture(t);
  const endpoint = route('upload-disconnect-once'); const value = submission(); const video = mp4();
  assert.equal((await post(endpoint, value)).status, 200);
  const pending = await (await post(endpoint + '/replays', replayBody(value, videoDescriptor(video)))).json();
  const form = new FormData(); form.append('key', pending.upload.fields.key);
  form.append('file', new Blob([video], { type: 'video/mp4' }), 'test.mp4');
  const encoded = new Request(pending.upload.url, { method: 'POST', body: form });
  const bytes = Buffer.from(await encoded.arrayBuffer());
  const agent = new Agent({ keepAlive: true, maxSockets: 1 }); t.after(() => agent.destroy());
  const warmed = await new Promise((resolve, reject) => {
    const request = httpRequest(new URL('/health', pending.upload.url), { agent }, response => {
      response.resume(); response.once('end', () => resolve(response.statusCode));
    });
    request.setTimeout(5_000, () => request.destroy(new Error('Connection warm-up timed out.')));
    request.once('error', reject); request.end();
  });
  assert.equal(warmed, 200);
  let continues = 0;
  const send = () => new Promise((resolve, reject) => {
    const request = httpRequest(pending.upload.url, { method: 'POST', agent, headers: {
      'Content-Type': encoded.headers.get('content-type'), 'Content-Length': bytes.length,
      ...(expectContinue ? { Expect: '100-continue' } : {}),
    } }, response => { response.resume(); response.once('end', () => resolve(response.statusCode)); });
    request.once('error', reject);
    request.setTimeout(5_000, () => request.destroy(new Error('Upload test timed out.')));
    if (expectContinue) {
      request.once('continue', () => { continues++; request.end(bytes); });
      request.flushHeaders();
    } else request.end(bytes);
  });
  await assert.rejects(send(), error => ['ECONNRESET', 'EPIPE'].includes(error.code));
  assert.equal(continues, 0, 'The first connection closes before permission to read the file');
  assert.equal(await send(), 204); assert.equal(continues, expectContinue ? 1 : 0);
  assert.equal((await post(endpoint + '/replays/' + pending.id + '/complete', replayComplete())).status, 200);
  const inspected = await state();
  assert.equal(inspected.submissions.length, 1); assert.equal(inspected.replays[0].status, 'ready');
  assert.equal(inspected.replays[0].sha256, digest(video));
  const attempts = inspected.requests.filter(entry => entry.path === new URL(pending.upload.url).pathname);
  assert.deepEqual(attempts.map(entry => entry.status), ['disconnected', 204]);
  assert.equal(attempts[0].expectContinue, expectContinue);
});

test('the disconnect fixture accepts a fresh media connection without injecting a fault', async t => {
  const { post, route, state } = await fixture(t);
  const endpoint = route('upload-disconnect-once'); const value = submission(); const video = mp4();
  assert.equal((await post(endpoint, value)).status, 200);
  const pending = await (await post(endpoint + '/replays', replayBody(value, videoDescriptor(video)))).json();
  const form = new FormData(); form.append('key', pending.upload.fields.key);
  form.append('file', new Blob([video], { type: 'video/mp4' }), 'test.mp4');
  const encoded = new Request(pending.upload.url, { method: 'POST', body: form });
  const bytes = Buffer.from(await encoded.arrayBuffer());
  let continued = false;
  const status = await new Promise((resolve, reject) => {
    const request = httpRequest(pending.upload.url, { method: 'POST', agent: false, headers: {
      'Content-Type': encoded.headers.get('content-type'), 'Content-Length': bytes.length, Expect: '100-continue',
    } }, response => { response.resume(); response.once('end', () => resolve(response.statusCode)); });
    request.once('error', reject);
    request.setTimeout(5_000, () => request.destroy(new Error('Upload test timed out.')));
    request.once('continue', () => { continued = true; request.end(bytes); });
    request.flushHeaders();
  });
  assert.equal(status, 204); assert.equal(continued, true);
  assert.equal((await post(endpoint + '/replays/' + pending.id + '/complete', replayComplete())).status, 200);
  const inspected = await state();
  assert.equal(inspected.replays[0].status, 'ready'); assert.equal(inspected.replays[0].sha256, digest(video));
  assert.deepEqual(inspected.requests.filter(entry => entry.path === new URL(pending.upload.url).pathname).map(entry => entry.status), [204]);
});

test('a distinct storage origin receives exact PNG and MP4 bytes without relay credentials', async t => {
  const { post, route, state, base } = await fixture(t, { separateStorage: true });
  const endpoint = route('contact'); const value = submission();
  const ticket = await (await post(endpoint + '/uploads', { submissionId: value.submissionId, screenshot })).json();
  assert.notEqual(new URL(ticket.url).origin, base);
  assert.equal((await upload(ticket)).status, 204);
  assert.equal((await post(endpoint, { ...value, screenshot, uploadId: ticket.uploadId })).status, 200);
  const pending = await (await post(endpoint + '/replays', replayBody(value))).json();
  assert.equal(new URL(pending.upload.url).origin, new URL(ticket.url).origin);
  assert.equal((await uploadReplay(pending)).status, 204);
  assert.equal((await post(endpoint + '/replays/' + pending.id + '/complete', {})).status, 200);
  const inspected = await state();
  const storageRequests = inspected.requests.filter(entry => entry.path.startsWith('/_test/uploads/'));
  assert.equal(storageRequests.length, 2);
  assert.deepEqual(storageRequests.map(entry => entry.sha256), [digest(png()), digest(mp4())]);
  assert.deepEqual(storageRequests.map(entry => entry.byteSize), [png().length, mp4().length]);
  assert.ok(storageRequests.every(entry => !entry.expectContinue && !entry.hasRelayKey && entry.bodyByteSize > entry.byteSize && entry.host === new URL(ticket.url).host));
  const denied = await fetch(new URL('/_test/submissions', ticket.url)); assert.equal(denied.status, 404);
});

for (const expectContinue of [false, true]) test(`storage accepts a body without issuing 100 Continue ${expectContinue ? 'despite an Expect header' : 'without an Expect header'}`, async t => {
  const { post, route, state } = await fixture(t, { separateStorage: true });
  const ticket = await (await post(route('upload-no-continue') + '/uploads', { submissionId: randomUUID(), screenshot })).json();
  const form = new FormData(); form.append('key', ticket.fields.key); form.append('file', new Blob([png()], { type: 'image/png' }), 'test.png');
  const encoded = new Request(ticket.url, { method: 'POST', body: form }); const bytes = Buffer.from(await encoded.arrayBuffer());
  let continues = 0;
  const status = await new Promise((resolve, reject) => {
    const request = httpRequest(ticket.url, { method: 'POST', headers: { 'Content-Type': encoded.headers.get('content-type'), 'Content-Length': bytes.length, ...(expectContinue ? { Expect: '100-continue' } : {}) } }, response => { response.resume(); response.once('end', () => resolve(response.statusCode)); });
    request.once('continue', () => { continues++; }); request.once('error', reject);
    request.setTimeout(5_000, () => request.destroy(new Error('The test upload waited for a handshake.')));
    request.end(bytes);
  });
  assert.equal(status, 204); assert.equal(continues, 0);
  const entry = (await state()).requests.find(entry => entry.path === new URL(ticket.url).pathname);
  assert.equal(entry.expectContinue, expectContinue); assert.equal(entry.sha256, digest(png()));
});

test('storage disconnects after consuming a complete MP4 once; explicit retry keeps bytes and receipt', async t => {
  const { post, route, state } = await fixture(t, { separateStorage: true });
  const endpoint = route('upload-disconnect-after-body-once'); const value = submission();
  const accepted = await (await post(endpoint, value)).json();
  const pending = await (await post(endpoint + '/replays', replayBody(value))).json();
  await assert.rejects(uploadReplay(pending), error => error instanceof TypeError);
  assert.equal((await post(endpoint + '/replays/' + pending.id + '/complete', {})).status, 400);
  const beforeRetry = await state();
  const dropped = beforeRetry.requests.find(entry => entry.status === 'disconnected-after-body');
  assert.equal(dropped.sha256, digest(mp4())); assert.equal(dropped.byteSize, mp4().length);
  assert.equal(dropped.expectContinue, false); assert.equal(dropped.hasRelayKey, false);
  assert.equal(beforeRetry.submissions.length, 1); assert.equal(beforeRetry.replays[0].status, 'pending');
  assert.deepEqual(await (await post(endpoint, value)).json(), accepted);
  assert.equal((await uploadReplay(pending)).status, 204);
  assert.equal((await post(endpoint + '/replays/' + pending.id + '/complete', {})).status, 200);
  const attempts = (await state()).requests.filter(entry => entry.path === new URL(pending.upload.url).pathname);
  assert.deepEqual(attempts.map(entry => entry.status), ['disconnected-after-body', 204]);
  assert.ok(attempts.every(entry => entry.sha256 === digest(mp4()) && !entry.expectContinue));
});

test('reset clears replay records and invalidates their storage tickets', async t => {
  const { post, route, base, state } = await fixture(t); const value = submission();
  assert.equal((await post(route('contact'), value)).status, 200);
  const pending = await (await post(route('contact') + '/replays', replayBody(value))).json();
  assert.equal((await post(base + '/_test/reset', {})).status, 200);
  assert.equal((await state()).submissions.length, 0); assert.equal((await state()).replays.length, 0);
  assert.equal((await uploadReplay(pending)).status, 404);
  assert.equal((await post(route('contact') + '/replays/' + pending.id + '/complete', replayComplete(value))).status, 404);
});
