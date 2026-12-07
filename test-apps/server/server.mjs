import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { validateMP4 } from './mp4.mjs';

export const teamId = 'local-team';
export const publishableKey = 'pk_local_test';
const fixturesURL = new URL('./relays.json', import.meta.url);
const maxJSON = 128 * 1024;
const maxData = 64 * 1024;
const maxScreenshot = 8 * 1024 * 1024;
const maxReplay = 2 * 1024 * 1024;
const defaultUploadLimits = { maxFiles: 10, maxFileBytes: 3 * 1024 * 1024, maxTotalFileBytes: 3 * 1024 * 1024 };
const maxRecords = 100;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const defaults = { enabled: true, screenshotEnabled: true, uploadLimits: defaultUploadLimits };
const failure = (status, message) => Object.assign(new Error(message), { status });
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const size = value => Buffer.byteLength(JSON.stringify(value));

async function body(request, limit) {
  const chunks = []; let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    request.receivedBodyBytes = length;
    if (length > limit) { request.resume(); throw failure(413, 'Request too large.'); }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function validJSON(value, limit) {
  let nodes = 0;
  function visit(entry, depth) {
    if (++nodes > 10_000 || depth > 32) return false;
    if (entry === null || typeof entry === 'string' || typeof entry === 'boolean') return true;
    if (typeof entry === 'number') return Number.isFinite(entry);
    return (Array.isArray(entry) ? entry : object(entry) ? Object.values(entry) : [undefined])
      .every(item => item !== undefined && visit(item, depth + 1));
  }
  return visit(value, 0) && size(value) <= limit;
}

function uploadLimits(value) {
  if (value === undefined) return defaultUploadLimits;
  if (!object(value) || !['maxFiles', 'maxFileBytes', 'maxTotalFileBytes'].every(key => Number.isSafeInteger(value[key]) && value[key] >= 0)) {
    throw failure(400, 'Attachment limits are not configured correctly for this relay.');
  }
  return value;
}

function headerValue(value, limit) {
  return typeof value === 'string' && Buffer.byteLength(value) <= limit && !/[\r\n\0]/.test(value);
}

async function parseSubmission(request, configuration, multipartBodyLimit) {
  const contentType = request.headers['content-type'] ?? '';
  const encoding = contentType.split(';')[0].trim().toLowerCase();
  const bytes = await body(request, encoding === 'multipart/form-data' ? multipartBodyLimit : maxJSON);
  if (encoding === 'application/json') {
    let value;
    try { value = JSON.parse(bytes.toString('utf8')); }
    catch { throw failure(400, 'Invalid JSON.'); }
    if (object(value) && Object.hasOwn(value, 'attachments')) throw failure(400, 'Attachments must be binary multipart parts.');
    return { value, key: request.headers['x-relay-key'], source: 'sdk', encoding: 'json' };
  }
  let entries;
  if (encoding === 'application/x-www-form-urlencoded') entries = new URLSearchParams(bytes.toString('utf8'));
  else if (encoding === 'multipart/form-data') {
    try { entries = await new Response(bytes, { headers: { 'Content-Type': contentType } }).formData(); }
    catch { throw failure(400, 'Invalid multipart form.'); }
  } else throw failure(415, 'Use JSON, URL-encoded fields or multipart form data.');
  const data = Object.create(null);
  const files = [];
  let key; let metadata; let count = 0; let textBytes = 0; let fileBytes = 0; let reserved = false;
  for (const [name, value] of entries) {
    if (name === '_relay_key' || name === '_relay_metadata') {
      if (typeof value !== 'string') throw failure(400, 'Transport fields must be text.');
      if (name === '_relay_metadata') {
        if (metadata !== undefined || Buffer.byteLength(value) > maxJSON) throw failure(400, 'Only one bounded _relay_metadata field is allowed.');
        try { metadata = JSON.parse(value); } catch { throw failure(400, 'Invalid Relay metadata JSON.'); }
        if (!object(metadata) || metadata.kind !== 'data' || Object.hasOwn(metadata, 'data') || Object.hasOwn(metadata, 'attachments')) throw failure(400, 'Multipart metadata must omit data and attachments.');
        continue;
      }
      if (key !== undefined) throw failure(400, 'Only one _relay_key field is allowed.');
      key = value;
      continue;
    }
    if (++count > 1000 || !headerValue(name, 128)) throw failure(400, 'Too many form parts or an invalid field name.');
    textBytes += Buffer.byteLength(name);
    if (typeof value === 'string') textBytes += Buffer.byteLength(value);
    if (textBytes > maxData) throw failure(413, 'Form text exceeds 64 KiB.');
    if (name.startsWith('_relay_')) { reserved = true; continue; }
    if (typeof value === 'string') {
      if (!Object.hasOwn(data, name)) data[name] = value;
      else if (Array.isArray(data[name])) data[name].push(value);
      else data[name] = [data[name], value];
    } else {
      const limits = uploadLimits(configuration.uploadLimits);
      if (!limits.maxFiles || !limits.maxFileBytes || !limits.maxTotalFileBytes || files.length >= limits.maxFiles ||
          value.size > limits.maxFileBytes || (fileBytes += value.size) > limits.maxTotalFileBytes) throw failure(413, 'Files exceed this relay\'s upload limits.');
      if (!headerValue(value.name, 765) || !headerValue(value.type, 127)) throw failure(400, 'Invalid filename or MIME type.');
      files.push({ value, field: name });
    }
  }
  if (metadata !== undefined && (encoding !== 'multipart/form-data' || key !== undefined || reserved)) throw failure(400, 'SDK multipart data cannot contain additional reserved transport fields.');
  if (metadata !== undefined) key = request.headers['x-relay-key'];
  if (request.headers['x-relay-key'] !== undefined && request.headers['x-relay-key'] !== key) throw failure(400, 'Conflicting credentials.');
  const attachments = [];
  for (const { value, field } of files) {
    let name = value.name;
    if (metadata?.sdk?.platform === 'react-native') {
      try { name = decodeURIComponent(name); } catch { throw failure(400, 'Invalid encoded React Native filename.'); }
    }
    if (!headerValue(name, 255)) throw failure(400, 'Invalid filename.');
    const bytes = Buffer.from(await value.arrayBuffer());
    attachments.push({ field, name, mimeType: value.type || 'application/octet-stream', byteSize: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  return {
    source: metadata === undefined ? 'html' : 'sdk', key,
    encoding: encoding === 'multipart/form-data' ? 'multipart' : 'urlencoded',
    value: { ...(metadata ?? { schemaVersion: 2, submissionId: randomUUID(), invokedAt: new Date().toISOString(), kind: 'data' }), data, ...(attachments.length ? { attachments } : {}) },
  };
}

function descriptor(value) {
  if (!object(value) || value.mimeType !== 'image/png' || !Number.isInteger(value.byteSize) || value.byteSize < 33 || value.byteSize > maxScreenshot ||
      Object.keys(value).some(key => !['mimeType', 'width', 'height', 'byteSize'].includes(key)) ||
      !Number.isInteger(value.width) || value.width < 1 || value.width > 8192 ||
      !Number.isInteger(value.height) || value.height < 1 || value.height > 8192) throw failure(400, 'Invalid PNG descriptor.');
  return { mimeType: 'image/png', width: value.width, height: value.height, byteSize: value.byteSize };
}

function videoDescriptor(value) {
  const fields = ['mimeType', 'byteSize', 'width', 'height', 'durationMs', 'startedBeforeEventMs', 'endedBeforeEventMs'];
  if (!object(value) || Object.keys(value).some(key => !fields.includes(key)) || value.mimeType !== 'video/mp4' ||
      !Number.isSafeInteger(value.byteSize) || value.byteSize < 1 || value.byteSize > maxReplay ||
      !['width', 'height'].every(key => Number.isInteger(value[key]) && value[key] > 0 && value[key] <= 720) ||
      !Number.isInteger(value.durationMs) || value.durationMs < 1 || value.durationMs > 10_000 ||
      !['startedBeforeEventMs', 'endedBeforeEventMs'].every(key => Number.isInteger(value[key]) && value[key] >= 0 && value[key] <= 10_000) ||
      Math.abs(value.startedBeforeEventMs - value.endedBeforeEventMs - value.durationMs) > 1) throw failure(400, 'Invalid replay video descriptor.');
  return Object.fromEntries(fields.map(key => [key, value[key]]));
}

async function replayBody(request, completion = false) {
  if ((request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') throw failure(415, 'Replay requests require JSON.');
  let value;
  try { value = JSON.parse((await body(request, maxJSON)).toString('utf8')); }
  catch (error) { if (error.status) throw error; throw failure(400, 'Invalid JSON.'); }
  if (completion) {
    if (!object(value) || Object.keys(value).length) throw failure(400, 'Replay completion requires an empty JSON object.');
  } else if (!object(value) || value.protocolVersion !== 1 || typeof value.submissionId !== 'string' || !uuid.test(value.submissionId)) throw failure(400, 'Invalid replay protocol or submission ID.');
  return value;
}

function validate(value, multipart = false) {
  if (!object(value) || value.schemaVersion !== 2 || !uuid.test(value.submissionId) ||
      !['data', 'diagnostic'].includes(value.kind) || typeof value.invokedAt !== 'string' || !Number.isFinite(Date.parse(value.invokedAt)) ||
      !object(value.app) || !object(value.sdk) || !object(value.device) || !object(value.context) || !validJSON(value.context, maxData) ||
      !Object.hasOwn(value, 'data') || !(multipart ? object(value.data) : validJSON(value.data, value.kind === 'diagnostic' ? 32 * 1024 : maxData))) throw failure(400, 'Invalid submission metadata.');
  if (value.kind === 'diagnostic' && (!object(value.data) || typeof value.data.type !== 'string' ||
      typeof value.data.truncated !== 'boolean' || !Object.hasOwn(value.data, 'value'))) throw failure(400, 'Invalid diagnostic data.');
}

/** Loopback test fixture only. No database, AWS, durable storage or production abuse protection. */
export function createTestServer({ loadFixtures = async () => JSON.parse(await readFile(fixturesURL, 'utf8')), waitMs = 30_000, multipartBodyLimit = 4 * 1024 * 1024,
  replayTicketTtlMs = 120_000, replayPendingTtlMs = 300_000, now = Date.now, storageOrigin } = {}) {
  const submissions = new Map(); const uploads = new Map(); const replays = new Map(); const attempts = new Map(); const requests = []; const waiting = new Map();
  const completedSockets = new WeakSet();
  const uploadOrigin = () => storageOrigin?.() ?? `http://127.0.0.1:${server.address().port}`;
  const mediaTicket = request => {
    const route = request.method === 'POST' && /^\/_test\/uploads\/([0-9a-f-]+)$/.exec(request.url?.split('?')[0] ?? '');
    return route && uploads.get(route[1]);
  };
  const remember = (map, key, value) => { map.set(key, value); if (map.size > maxRecords) map.delete(map.keys().next().value); };
  const cleanup = () => {
    const time = now();
    for (const [id, ticket] of uploads) if (ticket.expires <= time) uploads.delete(id);
    for (const replay of replays.values()) {
      if (replay.status === 'pending' && replay.expires <= time) {
        replay.status = 'omitted'; replay.reason = 'expired'; delete replay.sha256;
        uploads.delete(replay.id);
      }
    }
  };
  const disconnectUpload = request => {
    const path = request.url?.split('?')[0] ?? '';
    const ticket = mediaTicket(request);
    if (!ticket || ticket.expires <= now() || ticket.outcome !== 'upload-disconnect-once' || ticket.disconnected || !completedSockets.has(request.socket)) return false;
    ticket.disconnected = true;
    requests.push({ method: request.method, path, status: 'disconnected', bodyByteSize: 0, expectContinue: request.headers.expect?.toLowerCase() === '100-continue', host: request.headers.host, hasRelayKey: Boolean(request.headers['x-relay-key']) });
    if (requests.length > maxRecords) requests.shift();
    request.socket.destroy(); return true;
  };
  const server = createServer(async (request, response) => {
    if (disconnectUpload(request)) return;
    const path = request.url?.split('?')[0] ?? '/';
    const entry = { method: request.method, path, status: null, expectContinue: request.headers.expect?.toLowerCase() === '100-continue', contentType: request.headers['content-type'], host: request.headers.host, hasRelayKey: Boolean(request.headers['x-relay-key']) };
    if (!['/_test/submissions', '/health'].includes(path)) { requests.push(entry); if (requests.length > maxRecords) requests.shift(); }
    const release = () => { clearTimeout(waiting.get(response)); waiting.delete(response); };
    response.once('finish', () => { completedSockets.add(request.socket); entry.status = response.statusCode; entry.bodyByteSize = request.receivedBodyBytes ?? 0; release(); });
    response.once('close', () => { if (!response.writableFinished && entry.status === null) entry.status = 'cancelled'; entry.bodyByteSize = request.receivedBodyBytes ?? 0; release(); });
    const send = (status, value) => {
      if (response.destroyed) return;
      response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(value === undefined ? undefined : JSON.stringify(value));
    };
    try {
      cleanup();
      const origin = request.headers.origin;
      if (origin && !/^http:\/\/(?:127\.0\.0\.1|localhost):(?:4174|8081)$/.test(origin)) throw failure(403, 'Origin is not a local test app.');
      if (origin) { response.setHeader('Access-Control-Allow-Origin', origin); response.setHeader('Vary', 'Origin'); }
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Relay-Key');
      if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? '')) throw failure(403, 'Loopback host required.');
      if (request.method === 'OPTIONS') { send(204); return; }
      if (request.method === 'GET' && path === '/health') { send(200, { status: 'ok' }); return; }
      if (request.method === 'GET' && path === '/') {
        send(200, { teamId, publishableKey, relays: Object.keys(await loadFixtures()), submissions: '/_test/submissions' }); return;
      }
      if (request.method === 'GET' && path === '/_test/submissions') { send(200, { submissions: [...submissions.values()], replays: [...replays.values()].map(({ expires, ...replay }) => replay), requests, storageOrigin: uploadOrigin() }); return; }
      if (request.method === 'POST' && path === '/_test/reset') {
        if (request.headers['x-relay-key'] !== publishableKey) throw failure(401, 'Invalid test key.');
        for (const [pending, timer] of waiting) { clearTimeout(timer); pending.destroy(); }
        waiting.clear(); submissions.clear(); uploads.clear(); replays.clear(); attempts.clear(); requests.length = 0;
        send(200, { reset: true }); return;
      }
      const uploadRoute = /^\/_test\/uploads\/([0-9a-f-]+)$/.exec(path);
      if (request.method === 'POST' && uploadRoute) {
        if (request.headers['x-relay-key']) throw failure(400, 'Do not send the relay key to storage.');
        const ticket = uploads.get(uploadRoute[1]);
        if (!ticket) throw failure(404, 'Missing or expired upload ticket.');
        if (['upload-fail', 'replay-upload-fail'].includes(ticket.outcome)) throw failure(503, 'Intentional media upload failure.');
        const bytes = await body(request, (ticket.replay ? maxReplay : maxScreenshot) + 64 * 1024);
        let fields;
        try { fields = await new Response(bytes, { headers: { 'Content-Type': request.headers['content-type'] ?? '' } }).formData(); }
        catch { throw failure(400, 'Invalid upload multipart body.'); }
        const file = fields.get('file');
        if (fields.getAll('key').length !== 1 || fields.get('key') !== uploadRoute[1] ||
            fields.getAll('file').length !== 1 || [...fields.keys()].some(name => name !== 'key' && name !== 'file')) throw failure(400, 'Upload fields do not match the ticket.');
        if (!(file instanceof File) || file.type !== (ticket.replay ? 'video/mp4' : 'image/png')) throw failure(400, 'Unexpected media type.');
        const media = Buffer.from(await file.arrayBuffer());
        if (ticket.expires <= now() || uploads.get(uploadRoute[1]) !== ticket) throw failure(404, 'Missing or expired upload ticket.');
        if (ticket.replay) {
          const replay = ticket.replay;
          if (replay.status !== 'pending' || replay.expires <= now()) throw failure(409, 'Replay is no longer pending.');
          if (media.length !== replay.video.byteSize) throw failure(400, 'Video length does not match the ticket.');
          try { validateMP4(media, replay.video); } catch { throw failure(400, 'Invalid H.264 MP4 or video descriptor mismatch.'); }
          const sha256 = createHash('sha256').update(media).digest('hex');
          if (replay.sha256 && replay.sha256 !== sha256) throw failure(409, 'Replay video is immutable.');
          replay.sha256 = sha256;
        } else if (media.length !== ticket.screenshot.byteSize || media.length < 33 || !pngSignature.equals(media.subarray(0, 8)) || media.readUInt32BE(8) !== 13 || media.toString('ascii', 12, 16) !== 'IHDR' ||
            media.readUInt32BE(16) !== ticket.screenshot.width || media.readUInt32BE(20) !== ticket.screenshot.height) throw failure(400, 'PNG length or dimensions do not match the ticket.');
        entry.sha256 = ticket.replay?.sha256 ?? createHash('sha256').update(media).digest('hex');
        entry.byteSize = media.length;
        if (ticket.outcome === 'upload-disconnect-after-body-once' && !ticket.disconnected) {
          ticket.disconnected = true; entry.status = 'disconnected-after-body'; request.socket.destroy(); return;
        }
        ticket.uploaded = true; send(204); return;
      }
      const route = /^\/v1\/sdk\/teams\/([^/]+)\/relays\/([^/]+)(.*)$/.exec(path);
      if (route && !['', '/uploads', '/replays'].includes(route[3]) && !/^\/replays\/[0-9a-f-]+\/complete$/.test(route[3])) throw failure(404, 'Unknown test route.');
      if (!route) throw failure(404, 'Unknown test route or team.');
      let requestedTeam; let relayId;
      try { requestedTeam = decodeURIComponent(route[1]); relayId = decodeURIComponent(route[2]); }
      catch { throw failure(400, 'Invalid encoded ID.'); }
      if (requestedTeam !== teamId) throw failure(404, 'Unknown test route or team.');
      const fixtures = await loadFixtures();
      if (!Object.hasOwn(fixtures, relayId)) throw failure(404, 'Unknown relay. Check relays.json.');
      const fixture = fixtures[relayId];
      const configuration = { ...defaults, ...fixture };
      if (request.method !== 'POST') throw failure(405, 'Method not supported.');
      if (route[3].startsWith('/replays')) {
        if (request.headers['x-relay-key'] !== publishableKey) throw failure(401, 'Invalid test key.');
        if (configuration.enabled !== true) throw failure(403, 'Relay unavailable.');
        const completing = route[3] !== '/replays';
        const value = await replayBody(request, completing);
        cleanup();
        const id = completing ? route[3].split('/')[2] : undefined;
        const existing = completing ? [...replays.values()].find(replay => replay.id === id) : replays.get(value.submissionId);
        const accepted = submissions.get(completing ? existing?.submissionId : value.submissionId);
        if (!accepted) throw failure(404, 'Accept the event before attaching replay.');
        if (accepted.relayId !== relayId) throw failure(409, 'Submission ID already belongs to another relay.');
        if (accepted.source !== 'sdk') throw failure(400, 'Plain HTML submissions do not record replay.');
        const state = replay => ({ id: replay.id, status: replay.status, ...(replay.reason ? { reason: replay.reason } : {}) });
        if (completing) {
          if (!existing) throw failure(404, 'Unknown replay.');
          if (existing.status !== 'pending') { send(200, state(existing)); return; }
          if (fixture.outcome === 'replay-complete-fail') throw failure(503, 'Intentional replay completion failure.');
          if (!uploads.get(id)?.uploaded || !existing.sha256) throw failure(400, 'Replay upload is incomplete.');
          existing.status = 'ready'; uploads.delete(id);
          send(200, state(existing)); return;
        }
        if (Object.keys(value).some(key => !['protocolVersion', 'submissionId', 'video', 'omitted'].includes(key)) || Object.hasOwn(value, 'video') === Object.hasOwn(value, 'omitted')) throw failure(400, 'Provide video or an omission reason.');
        const video = Object.hasOwn(value, 'video') ? videoDescriptor(value.video) : undefined;
        if (!video && (typeof value.omitted !== 'string' || !/^[\x20-\x7e]{1,64}$/.test(value.omitted) || !value.omitted.trim())) throw failure(400, 'Invalid replay omission reason.');
        if (existing?.status !== undefined && existing.status !== 'pending') { send(200, state(existing)); return; }
        if (existing && video && JSON.stringify(existing.video) !== JSON.stringify(video)) throw failure(409, 'Replay video descriptor is immutable.');
        if (existing && !video) { send(200, state(existing)); return; }
        const replay = existing ?? { id: randomUUID(), submissionId: value.submissionId, relayId, status: video ? 'pending' : 'omitted', ...(video ? { video } : { reason: value.omitted }), expires: now() + replayPendingTtlMs };
        if (!existing) remember(replays, value.submissionId, replay);
        if (!video) { send(200, state(replay)); return; }
        let ticket = uploads.get(replay.id);
        if (!ticket) {
          ticket = { submissionId: value.submissionId, relayId, replay, expires: now() + replayTicketTtlMs, uploaded: Boolean(replay.sha256), outcome: fixture.outcome };
          remember(uploads, replay.id, ticket);
        }
        send(200, { ...state(replay), upload: { url: `${uploadOrigin()}/_test/uploads/${replay.id}`, fields: { key: replay.id } } });
        return;
      }
      const { value, key, source, encoding } = await parseSubmission(request, configuration, multipartBodyLimit);
      if (key !== publishableKey) throw failure(401, 'Invalid test key.');
      if (configuration.enabled !== true || typeof configuration.screenshotEnabled !== 'boolean') throw failure(403, 'Relay unavailable.');
      if (route[3] === '/uploads' && encoding !== 'json') throw failure(415, 'Upload tickets require JSON.');
      const submissionId = value?.submissionId;
      if (!object(value) || typeof submissionId !== 'string' || !uuid.test(submissionId)) throw failure(400, 'submissionId must be a UUID.');
      const accepted = submissions.get(submissionId);
      if (accepted) {
        if (accepted.relayId !== relayId) throw failure(409, 'Submission ID already belongs to another relay.');
        send(200, { receipt: accepted.receipt }); return;
      }
      if (route[3] === '/uploads') {
        if (!configuration.screenshotEnabled) throw failure(400, 'Screenshots disabled for this relay.');
        const screenshot = descriptor(value.screenshot); const uploadId = randomUUID(); const expires = now() + 120_000;
        remember(uploads, uploadId, { submissionId, relayId, screenshot, expires, uploaded: false, outcome: fixture.outcome });
        send(200, { uploadId, url: `${uploadOrigin()}/_test/uploads/${uploadId}`, expiresAt: new Date(expires).toISOString(), fields: { key: uploadId } }); return;
      }
      if (source === 'sdk') validate(value, encoding === 'multipart');
      if (Object.hasOwn(value, 'screenshot') || Object.hasOwn(value, 'uploadId')) {
        const ticket = uploads.get(value.uploadId); const screenshot = descriptor(value.screenshot);
        if (!configuration.screenshotEnabled || !ticket?.uploaded || ticket.submissionId !== submissionId || ticket.relayId !== relayId ||
            JSON.stringify(ticket.screenshot) !== JSON.stringify(screenshot)) throw failure(400, 'Screenshot does not match a completed upload.');
      }
      const attempt = (attempts.get(submissionId) ?? 0) + 1; remember(attempts, submissionId, attempt);
      if (fixture.outcome === 'fail-once' && attempt === 1) throw failure(503, 'Intentional first-attempt failure. Retry the same submission.');
      const accept = () => {
        if (response.destroyed) return;
        const existing = submissions.get(submissionId);
        if (existing) {
          if (existing.relayId !== relayId) send(409, { error: 'Submission ID already belongs to another relay.' });
          else send(200, { receipt: existing.receipt });
          return;
        }
        const receipt = { id: randomUUID(), submissionId, receivedAt: new Date().toISOString() };
        const { uploadId, ...submission } = value;
        remember(submissions, submissionId, { relayId, source, encoding, submission, receipt, attempts: attempt });
        if (uploadId) uploads.delete(uploadId);
        send(200, { receipt });
      };
      if (fixture.outcome === 'wait') {
        if (waiting.size >= 8) throw failure(429, 'Too many pending test requests.');
        const timer = setTimeout(accept, waitMs); timer.unref(); waiting.set(response, timer);
      } else accept();
    } catch (error) { send(error.status ?? 500, { error: error.status ? error.message : 'Could not read the test fixture.' }); }
  });
  server.on('checkContinue', (request, response) => {
    if (disconnectUpload(request)) return;
    if (mediaTicket(request)?.outcome !== 'upload-no-continue') response.writeContinue();
    server.emit('request', request, response);
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 60_000;
  return server;
}

/** Separate loopback storage origin using the same bounded tickets and request history. */
export function createStorageServer(api) {
  const allowed = request => request.url?.split('?')[0] === '/health' || /^\/_test\/uploads\/[0-9a-f-]+$/.test(request.url?.split('?')[0] ?? '');
  const forward = event => (request, response) => {
    if (allowed(request)) api.emit(event, request, response);
    else { response.writeHead(404, { 'Content-Type': 'application/json' }); response.end('{"error":"Storage route required."}'); }
  };
  const storage = createServer(forward('request'));
  storage.on('checkContinue', forward('checkContinue'));
  storage.requestTimeout = api.requestTimeout; storage.headersTimeout = api.headersTimeout; storage.keepAliveTimeout = api.keepAliveTimeout;
  return storage;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.RELAY_TEST_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('RELAY_TEST_PORT must be a valid port.');
  const storagePort = process.env.RELAY_TEST_STORAGE_PORT === undefined ? undefined : Number(process.env.RELAY_TEST_STORAGE_PORT);
  if (storagePort !== undefined && (!Number.isInteger(storagePort) || storagePort < 1 || storagePort > 65535 || storagePort === port)) throw new Error('RELAY_TEST_STORAGE_PORT must be a different valid port.');
  let storage;
  const server = createTestServer({ storageOrigin: () => storage?.address() ? `http://127.0.0.1:${storage.address().port}` : undefined });
  const failed = error => { process.stderr.write(`Test server: ${error.message}\n`); process.exitCode = 1; for (const listener of [server, storage]) { listener?.closeAllConnections(); listener?.close(); } };
  server.on('error', failed);
  if (storagePort !== undefined) {
    storage = createStorageServer(server); storage.on('error', failed);
    storage.listen(storagePort, '127.0.0.1', () => process.stdout.write(`Relay test storage: http://127.0.0.1:${storagePort}\n`));
  }
  server.listen(port, '127.0.0.1', () => process.stdout.write(`Relay test server: http://127.0.0.1:${port}\nTeam: ${teamId}\nPublishable test key: ${publishableKey}\nSynthetic test data only; all state is in memory.\n`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { for (const listener of [server, storage]) { listener?.closeAllConnections(); listener?.close(); } });
}
