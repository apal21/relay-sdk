// Local transport faults for native instrumentation. Never use with customer data.
import { createServer } from 'node:http';
import { createSecureServer, constants } from 'node:http2';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createConnection } from 'node:net';

const routes = new Set(['/echo', '/h2', '/drop-after-body-once', '/drop-during-body-once', '/drop-response-once',
  '/http1-close-idle', '/slow-read', '/wait', '/refused-stream-once', '/goaway-once',
  '/oversized-response', '/gzip-oversized-response', '/empty204', '/origin-auth']);
const oversized = Buffer.from(JSON.stringify({ value: 'x'.repeat(70 * 1024) }));
const safeHeaders = headers => Object.fromEntries(['expect', 'content-length', 'transfer-encoding', 'connection']
  .filter(name => typeof headers[name] === 'string').map(name => [name, headers[name].slice(0, 128)]));
const listen = (server, port) => new Promise((resolvePort, reject) => {
  const failed = error => { server.off('listening', ready); reject(error); };
  const ready = () => { server.off('error', failed); resolvePort(server.address().port); };
  server.once('error', failed); server.once('listening', ready); server.listen(port, '127.0.0.1');
});
const delay = (response, ms) => new Promise(resolveDelay => {
  const closed = () => { clearTimeout(timer); resolveDelay(false); };
  const timer = setTimeout(() => { response.off('close', closed); resolveDelay(true); }, ms);
  response.once('close', closed);
});

export async function startHarness({ httpPort = 0, tlsPort = 0, bodyLimit = 8 * 1024 * 1024, waitMs = 10_000 } = {}) {
  if (![httpPort, tlsPort].every(port => Number.isInteger(port) && port >= 0 && port <= 65535) ||
      !Number.isSafeInteger(bodyLimit) || bodyLimit < 1 || !Number.isInteger(waitMs) || waitMs < 1 || waitMs > 30_000) {
    throw new Error('Invalid native HTTP harness options.');
  }
  const directory = mkdtempSync(join(tmpdir(), 'relay-native-http-'));
  const servers = []; const sockets = new Set(); const sessions = new Set(); const timers = new Set();
  const activeStreams = new WeakMap(); const draining = new Set();
  const attempts = new Map(); const requests = []; let requestCount = 0; let closing;
  let proxyChallenges = 0; let proxyTunnels = 0;
  const onSignal = () => { void close(); };
  const close = () => closing ??= (async () => {
    process.off('SIGINT', onSignal); process.off('SIGTERM', onSignal);
    for (const timer of timers) clearTimeout(timer);
    for (const session of sessions) session.destroy();
    for (const socket of sockets) socket.destroy();
    await Promise.all(servers.map(server => new Promise(done => server.listening ? server.close(() => done()) : done())));
    rmSync(directory, { recursive: true, force: true });
  })();
  const later = (action, ms) => {
    const timer = setTimeout(() => { timers.delete(timer); action(); }, ms); timer.unref(); timers.add(timer);
  };
  const drain = session => {
    if (session.destroyed) draining.delete(session);
    else if (draining.has(session) && !activeStreams.get(session)?.size) session.destroy();
  };
  const send = (response, status, value, headers = {}) => {
    if (response.destroyed || response.headersSent) return;
    const bytes = value === undefined ? undefined : Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
    response.writeHead(status, { ...(bytes ? { 'Content-Type': 'application/json', 'Content-Length': bytes.length } : {}), ...headers });
    response.end(bytes);
  };
  try {
    const keyPath = join(directory, 'key.pem'); const certPath = join(directory, 'certificate.pem');
    const configPath = join(directory, 'openssl.cnf');
    writeFileSync(configPath, '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1,DNS:localhost\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyEncipherment,keyCertSign\nextendedKeyUsage=serverAuth\n');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '1',
      '-config', configPath, '-keyout', keyPath, '-out', certPath], { stdio: 'ignore', timeout: 15_000 });
    const certificate = readFileSync(certPath, 'utf8');
    const handle = async (request, response) => {
      request.on('error', () => {}); response.on('error', () => {});
      const protocol = request.httpVersionMajor === 2 ? 'h2' : 'http/1.1';
      const url = new URL(request.url ?? '/', 'http://localhost'); const route = url.pathname;
      const testCase = url.searchParams.get('case') ?? '';
      if (!/^[a-zA-Z0-9_-]{0,80}$/.test(testCase)) { send(response, 400, { error: 'Invalid test case.' }); return; }
      if (route === '/certificate.pem' && request.method === 'GET') { send(response, 200, Buffer.from(certificate), { 'Content-Type': 'application/x-pem-file' }); return; }
      if (route === '/health' && request.method === 'GET') { send(response, 200, { httpPort, tlsPort, protocol }); return; }
      if (route === '/state' && request.method === 'GET') {
        send(response, 200, { requestCount, attempts: Object.fromEntries(attempts), requests, proxyChallenges, proxyTunnels }); return;
      }
      if (route === '/reset' && request.method === 'POST') { attempts.clear(); requests.length = 0; requestCount = 0; proxyChallenges = 0; proxyTunnels = 0; send(response, 200, { reset: true }); return; }
      if (!routes.has(route)) { send(response, 404, { error: 'Unknown harness route.' }); return; }
      if (!['GET', 'POST'].includes(request.method) || (request.method !== 'POST' &&
          !['/h2', '/http1-close-idle', '/oversized-response', '/gzip-oversized-response', '/empty204'].includes(route))) {
        send(response, 405, { error: 'Method not supported.' }); return;
      }
      const key = route + (testCase ? '?case=' + testCase : ''); const attempt = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, attempt); if (attempts.size > 256) attempts.delete(attempts.keys().next().value);
      const record = { route, case: testCase, attempt, protocol, byteSize: 0, sha256: createHash('sha256').digest('hex'), complete: false, aborted: false };
      requestCount++; requests.push(record); if (requests.length > 256) requests.shift();
      const deadline = setTimeout(() => response.destroy(), Math.max(30_000, waitMs + 5000)); deadline.unref(); timers.add(deadline);
      response.once('close', () => { clearTimeout(deadline); timers.delete(deadline); record.aborted = !response.writableFinished; });
      const stream = response.stream;
      if (stream) stream.on('error', () => {});
      if (['/refused-stream-once', '/goaway-once', '/h2'].includes(route) && protocol !== 'h2') {
        send(response, 400, { error: 'HTTP/2 required.', protocol }); return;
      }
      if (route === '/http1-close-idle' && protocol === 'h2') { send(response, 400, { error: 'HTTP/1.1 required.', protocol }); return; }
      if (attempt === 1 && route === '/refused-stream-once') { stream.close(constants.NGHTTP2_REFUSED_STREAM); return; }
      if (attempt === 1 && route === '/goaway-once') {
        const session = stream.session;
        session.goaway(constants.NGHTTP2_NO_ERROR, Math.max(0, stream.id - 2));
        stream.close(constants.NGHTTP2_REFUSED_STREAM);
        later(() => { draining.add(session); drain(session); }, 100); return;
      }
      if (route === '/slow-read' && !await delay(response, waitMs)) return;
      const hash = createHash('sha256'); let dropped = false;
      try {
        for await (const chunk of request.iterator({ destroyOnReturn: false })) {
          record.byteSize += chunk.length; hash.update(chunk);
          if (record.byteSize > bodyLimit) { request.resume(); throw Object.assign(new Error('Body too large.'), { status: 413 }); }
          if (route === '/drop-during-body-once' && attempt === 1) { dropped = true; response.destroy(); break; }
        }
        record.complete = !dropped;
      } finally { record.sha256 = hash.digest('hex'); }
      if (dropped || response.destroyed) return;
      if (route === '/drop-after-body-once' && attempt === 1) { response.destroy(); return; }
      if (route === '/wait' && !await delay(response, waitMs)) return;
      if (route === '/origin-auth') { send(response, 401, { error: 'Origin authentication required.' }, { 'WWW-Authenticate': 'Basic realm="RelayOrigin"' }); return; }
      const echo = { sha256: record.sha256, byteSize: record.byteSize, contentType: String(request.headers['content-type'] ?? '').slice(0, 128),
        protocol, attempts: attempt, headers: safeHeaders(request.headers),
        hasAuthorization: Boolean(request.headers.authorization), hasProxyAuthorization: Boolean(request.headers['proxy-authorization']) };
      if (route === '/drop-response-once' && attempt === 1) {
        const bytes = Buffer.from(JSON.stringify(echo));
        response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': bytes.length + 32 });
        response.write(bytes, () => response.destroy()); return;
      }
      if (route === '/http1-close-idle') {
        const socket = request.socket; response.once('finish', () => later(() => socket.destroy(), 25));
      }
      if (route === '/empty204') { send(response, 204); return; }
      if (route === '/oversized-response') { send(response, 200, oversized); return; }
      if (route === '/gzip-oversized-response') { send(response, 200, gzipSync(oversized), { 'Content-Encoding': 'gzip' }); return; }
      send(response, 200, echo);
    };
    const dispatch = (request, response) => { void handle(request, response).catch(error => send(response, error.status ?? 400, { error: error.status === 413 ? 'Body too large.' : 'Request interrupted.' })); };
    const http = createServer(dispatch);
    const tls = createSecureServer({ key: readFileSync(keyPath), cert: certificate, allowHTTP1: true }, dispatch);
    // Only the synthetic TLS endpoint is reachable through this authenticated proxy.
    http.on('connect', (request, socket, head) => {
      request.on('error', () => {}); socket.on('error', () => {});
      if (request.url !== `127.0.0.1:${tlsPort}`) { socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); return; }
      const expected = 'Basic ' + Buffer.from('relay-proxy:local-test').toString('base64');
      if (request.headers['proxy-authorization'] !== expected) {
        proxyChallenges++;
        socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="RelayLocal"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); return;
      }
      const upstream = createConnection({ host: '127.0.0.1', port: tlsPort });
      sockets.add(upstream);
      upstream.on('error', () => socket.destroy());
      upstream.once('close', () => { sockets.delete(upstream); socket.destroy(); });
      socket.once('close', () => upstream.destroy());
      upstream.once('connect', () => {
        if (socket.destroyed) { upstream.destroy(); return; }
        proxyTunnels++;
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        socket.pipe(upstream); upstream.pipe(socket);
      });
    });
    for (const server of [http, tls]) {
      servers.push(server); server.requestTimeout = 35_000;
      server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
      server.on('session', session => {
        sessions.add(session); const streams = new Set(); activeStreams.set(session, streams); session.on('error', () => {});
        session.on('stream', stream => { streams.add(stream); stream.once('close', () => { streams.delete(stream); drain(session); }); });
        session.once('close', () => { sessions.delete(session); draining.delete(session); });
      });
      server.on('tlsClientError', () => {});
    }
    httpPort = await listen(http, httpPort); tlsPort = await listen(tls, tlsPort);
    process.on('SIGINT', onSignal); process.on('SIGTERM', onSignal);
    return { httpPort, tlsPort, certificate, close };
  } catch (error) { await close(); throw error; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startHarness({ httpPort: Number(process.env.RELAY_NATIVE_HTTP_PORT ?? 8891), tlsPort: Number(process.env.RELAY_NATIVE_TLS_PORT ?? 8892) })
    .then(({ httpPort, tlsPort }) => process.stdout.write(JSON.stringify({ httpPort, tlsPort }) + '\n'))
    .catch(() => { process.stderr.write('Native HTTP harness failed to start.\n'); process.exitCode = 1; });
}
