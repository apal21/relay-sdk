import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { version: expectedSDKVersion } = JSON.parse(await readFile(resolve(root, 'node_modules/@feedbackrelay/web/package.json'), 'utf8'));
if (typeof expectedSDKVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(expectedSDKVersion)) throw new Error('Invalid installed Relay web SDK version. Reinstall the SDK package.');
const dist = resolve(root, 'dist');
await stat(resolve(dist, 'index.html')).catch(() => { throw new Error('Run npm run build:web before testing.'); });
// Reuse the repository's installed browser-test tools; no app dependency is added.
const { chromium, firefox, webkit } = createRequire(resolve(root, '../../sdk/web/package.json'))('@playwright/test');
const engines = { chromium, firefox, webkit };
const selected = process.argv.slice(2);
if (selected.some(name => !Object.hasOwn(engines, name))) throw new Error('Choose chromium, firefox or webkit.');
const api = 'http://127.0.0.1:8787';
const server = createServer(async (request, response) => {
  const path = resolve(dist, `.${decodeURIComponent(new URL(request.url, 'http://localhost').pathname)}`);
  if (path !== dist && !path.startsWith(dist + sep)) { response.writeHead(403).end(); return; }
  try {
    const file = path === dist ? resolve(dist, 'index.html') : path;
    response.setHeader('Content-Type', extname(file) === '.js' ? 'text/javascript' : extname(file) === '.html' ? 'text/html' : 'application/json');
    response.end(await readFile(file));
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(8081, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const rows = async () => (await (await fetch(`${api}/_test/submissions`)).json()).submissions;
const replayFor = async submissionId => {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const value = (await (await fetch(`${api}/_test/submissions`)).json()).replays.find(row => row.submissionId === submissionId);
    if (value && value.status !== 'pending') return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Replay did not finish for ${submissionId}`);
};

try {
  for (const [name, engine] of Object.entries(engines)) {
    if (selected.length && !selected.includes(name)) continue;
    let browser;
    try { browser = await engine.launch({ headless: true, timeout: 20_000 }); }
    catch (error) { console.error(`${name}: UNAVAILABLE — ${error.message}`); process.exitCode = 1; continue; }
    try {
      const page = await browser.newPage({ viewport: { width: 1000, height: 900 }, deviceScaleFactor: 1 });
      const settingsRequests = [];
      page.on('request', request => { if (request.method() === 'GET' && request.url().includes('/v1/sdk/teams/')) settingsRequests.push(request.url()); });
      page.on('request', request => { if (request.url().includes('/_test/uploads/')) assert.equal(request.headers()['x-relay-key'], undefined); });
      const fresh = async () => {
        await page.goto(base);
        await page.waitForFunction(() => document.querySelector('[data-testid="test.status"]')?.textContent === 'Ready');
      };
      const tap = title => page.getByRole('button', { name: title, exact: true }).click();
      const status = text => page.waitForFunction(value => document.querySelector('[data-testid="test.status"]')?.textContent?.includes(value), text);
      const accepted = async (appId = base) => {
        await status('Accepted:');
        const id = (await page.getByTestId('test.status').innerText()).split('Accepted: ')[1];
        const body = (await rows()).find(row => row.submission.submissionId === id).submission;
        assert.equal(body.sdk.version, expectedSDKVersion);
        assert.equal(body.app.id, appId);
        return body;
      };
      const failure = async code => {
        await status(`Error [${code}]`);
        return (await page.getByTestId('test.status').innerText()).split('Submission: ')[1];
      };

      await fresh();
      const textFile = { name: 'notes 雪.txt', mimeType: 'text/plain', buffer: Buffer.from('Multipart fixture\n雪\n') };
      const binaryFile = { name: 'data.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([0, 1, 127, 255]) };
      await page.locator('input[type="file"]').setInputFiles([textFile, binaryFile]);
      const htmlResponse = page.waitForResponse(response => response.request().method() === 'POST' && response.url() === `${api}/v1/sdk/teams/local-team/relays/contact`);
      await tap('Submit browser form');
      const html = await htmlResponse; assert.equal(html.status(), 200);
      const htmlReceipt = (await html.json()).receipt;
      const htmlRow = (await rows()).find(row => row.receipt.submissionId === htmlReceipt.submissionId);
      assert.equal(htmlRow.source, 'html'); assert.deepEqual(htmlRow.submission.data.tags, ['mobile', 'web']);
      assert.equal(htmlRow.submission.sdk, undefined); assert.equal(htmlRow.submission.screenshot, undefined);
      assert.equal(htmlRow.encoding, 'multipart');
      assert.deepEqual(htmlRow.submission.attachments.map(file => [file.name, file.byteSize, file.sha256]),
        [textFile, binaryFile].map(file => [file.name, file.buffer.length, createHash('sha256').update(file.buffer).digest('hex')]));
      console.log(`${name}: plain HTML action passed`);

      await fresh(); await page.getByRole('checkbox', { name: 'Enhance this form with the web SDK' }).check();
      await page.locator('input[type="file"]').setInputFiles([textFile, binaryFile]);
      await tap('Submit browser form');
      await page.waitForFunction(() => document.querySelector('form [role="status"]')?.textContent?.startsWith('Accepted:'));
      const enhancedId = (await page.locator('form [role="status"]').innerText()).split('Accepted: ')[1];
      const enhanced = (await rows()).find(row => row.submission.submissionId === enhancedId).submission;
      assert.deepEqual(enhanced.data.tags, ['mobile', 'web']); assert.equal(enhanced.data._relay_key, undefined);
      assert.equal(enhanced.sdk.platform, 'web'); assert.equal(enhanced.sdk.version, expectedSDKVersion); assert.equal(enhanced.app.id, base);
      assert.ok(enhanced.screenshot.byteSize > 0); assert.ok(page.url().startsWith(base));
      assert.deepEqual(enhanced.attachments.map(file => file.sha256), [textFile, binaryFile].map(file => createHash('sha256').update(file.buffer).digest('hex')));
      console.log(`${name}: enhanced FormData and binary screenshot passed`);

      await fresh(); await tap('Send form data'); let body = await accepted();
      assert.equal(body.kind, 'data'); assert.equal(body.data.count, 0); assert.equal(body.data.consent, false);
      assert.deepEqual(body.data.tags, ['mobile', 'test']); assert.ok(body.screenshot.byteSize > 0);
      assert.equal(await page.getByRole('dialog').count(), 0);
      console.log(`${name}: developer form data and diagnostics passed`);

      await fresh(); await page.getByTestId('test.appId').fill('app.feedbackrelay.explicit-test');
      await tap('Apply connection'); await status('Ready'); await tap('Send form data');
      await accepted('app.feedbackrelay.explicit-test');
      console.log(`${name}: optional app identity override passed`);

      await fresh(); await tap('diagnostic'); await tap('Send an error'); body = await accepted();
      assert.equal(body.kind, 'diagnostic'); assert.equal(body.data.type, 'error');
      await tap('Send a circular diagnostic'); body = await accepted();
      assert.deepEqual(body.data.value.self, { $ref: '#' }); assert.ok(!JSON.stringify(body).includes('synthetic-secret'));
      console.log(`${name}: errors and circular objects passed`);

      await fresh(); await tap('Send multipart text'); body = await accepted();
      assert.deepEqual(body.data.tag, ['one', 'two']); assert.equal(body.attachments, undefined);
      await tap('Send multipart files'); body = await accepted();
      assert.deepEqual(body.data.tag, ['one', 'two']); assert.equal(body.attachments.length, 2);
      assert.equal(body.attachments[0].sha256, createHash('sha256').update('Host-owned fixture\n').digest('hex'));
      assert.equal(body.attachments[1].name, 'pixel 雪.png'); assert.ok(body.screenshot);
      console.log(`${name}: original multipart fields and file bytes passed`);

      await fresh(); await tap('Send an object with a URI'); body = await accepted();
      assert.equal(body.kind, 'data'); assert.equal(body.data.uri, 'file:///not-an-attachment');
      assert.equal(body.data.password, 'explicit form data'); assert.equal(body.attachments, undefined);
      console.log(`${name}: URI-shaped objects remain exact JSON`);

      await fresh(); await page.getByRole('switch', { name: 'Allow screenshot or replay media' }).uncheck(); await tap('Apply connection'); await status('Ready');
      await tap('Send form data'); assert.equal((await accepted()).screenshot, undefined);
      await fresh(); await page.getByRole('switch', { name: 'Skip screenshot or replay for this send' }).check();
      await tap('Send form data'); assert.equal((await accepted()).screenshot, undefined);
      console.log(`${name}: screenshot restrictions passed`);

      await fresh(); await page.getByTestId('test.relay').fill('missing'); await tap('Send form data'); await failure('delivery');
      await fresh(); await tap('Reject oversized data'); await failure('invalid-data');
      await fresh(); await tap('Reject reserved form field'); await failure('invalid-data');
      console.log(`${name}: server and strict-data rejection passed`);

      await fresh(); await tap('fail-once'); await tap('Send form data'); const failedId = await failure('delivery');
      await tap('Retry same submission'); assert.equal((await accepted()).submissionId, failedId);
      await fresh(); await tap('upload-fail'); await tap('Send form data'); const uploadId = await failure('delivery');
      await page.getByRole('switch', { name: 'Skip screenshot or replay for this send' }).check(); await tap('Retry same submission'); body = await accepted();
      assert.equal(body.submissionId, uploadId); assert.equal(body.screenshot, undefined);
      console.log(`${name}: same-ID retry and upload-failure recovery passed`);

      await fresh(); await page.getByRole('switch', { name: 'Record local replay' }).check();
      await page.getByTestId('test.replayFPS').fill('1'); await tap('Apply connection'); await status('Ready');
      await page.waitForTimeout(2_100); await tap('Send form data'); body = await accepted(); assert.equal(body.screenshot, undefined);
      let replay = await replayFor(body.submissionId);
      assert.ok(['ready', 'omitted'].includes(replay.status));
      if (replay.status === 'ready') {
        assert.equal(replay.video.mimeType, 'video/mp4'); assert.ok(replay.video.durationMs > 0 && replay.video.durationMs <= 10_000);
        assert.ok(replay.video.width <= 720 && replay.video.height <= 720); assert.match(replay.sha256, /^[0-9a-f]{64}$/);
      } else assert.ok(replay.reason);
      await tap('Clear replay history'); await status('Replay history cleared');
      await tap('Destroy replay recorder'); await status('Recorder destroyed');
      await tap('Send form data'); body = await accepted();
      const afterDestroy = (await (await fetch(`${api}/_test/submissions`)).json()).replays.find(row => row.submissionId === body.submissionId);
      assert.equal(body.screenshot, undefined); assert.equal(afterDestroy, undefined);
      await tap('Send to two relays'); await status('Accepted:');
      const peerReceipts = JSON.parse(await page.getByTestId('test.report').innerText());
      assert.equal(peerReceipts.length, 2);
      const afterPeers = await (await fetch(`${api}/_test/submissions`)).json();
      for (const receipt of peerReceipts) {
        const peer = afterPeers.submissions.find(row => row.submission.submissionId === receipt.submissionId);
        assert.ok(peer); assert.equal(peer.submission.screenshot, undefined);
        assert.equal(afterPeers.replays.find(row => row.submissionId === receipt.submissionId), undefined);
      }
      await page.getByRole('switch', { name: 'Record local replay' }).uncheck(); await tap('Apply connection'); await status('Ready');
      await tap('Send form data'); assert.ok((await accepted()).screenshot);
      console.log(`${name}: replay opt-in, video/omission, clear, destroy and off passed`);

      await fresh(); await tap('wait'); await tap('Send form data'); await status('Sending to wait');
      await tap('Cancel active sends'); await failure('cancelled'); await tap('Destroy client'); await status('Destroyed.');
      console.log(`${name}: cancellation and destroy passed`);
      assert.equal(settingsRequests.length, 0, 'SDK sends must not fetch relay settings');
    } finally { await browser.close(); }
  }
} finally {
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
