import React, { useEffect, useRef, useState } from 'react';
import { AppState, Platform, Pressable, ScrollView, StatusBar, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { createRelayClient, RelaySendError, type JSONValue, type RelayClient, type RelaySendOptions } from '@feedbackrelay/react-native';
import { createReplayRecorder } from '@feedbackrelay/react-native-replay';
import { keepReplayPreview, keepScreenshot, type LocalReplayPreview, type LocalScreenshot } from './local-media';
import { fileFormData } from './fixtures';
import VideoPreview from './VideoPreview';
import ScreenshotPreview from './ScreenshotPreview';

type Retry = { data: unknown; submissionId: string; screenshot: boolean; context: Record<string, JSONValue> };
const team = { teamId: 'local-team', publishableKey: 'pk_local_test' };
const relays = ['contact', 'diagnostic', 'fail-once', 'wait', 'upload-fail', 'upload-disconnect-once', 'replay-upload-fail', 'replay-complete-fail', 'small-files', 'uploads-disabled', 'disabled'];
function Button({ title, onPress, disabled = false, id }: { title: string; onPress: () => void; disabled?: boolean; id?: string }) {
  return <Pressable testID={id} accessibilityRole="button" accessibilityLabel={title} disabled={disabled}
    accessibilityState={{ disabled }} style={[styles.button, disabled && styles.disabled]} onPress={onPress}>
    <Text style={styles.buttonText}>{title}</Text>
  </Pressable>;
}

export default function App() {
  const client = useRef<RelayClient | null>(null);
  const controllers = useRef(new Set<AbortController>());
  const temporaryClients = useRef(new Map<string, RelayClient>());
  const retry = useRef<Retry | null>(null);
  const recorder = useRef<ReturnType<typeof createReplayRecorder> | null>(null);
  const previewGeneration = useRef(0);
  const previewFile = useRef<LocalReplayPreview | null>(null);
  const previewCleanup = useRef(Promise.resolve());
  const screenshotFile = useRef<LocalScreenshot | null>(null);
  const mediaGeneration = useRef(0);
  const context = useRef<Record<string, JSONValue>>({ source: 'expo-test-app', platform: Platform.OS });
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:8787');
  const [appId, setAppId] = useState('');
  const [connection, setConnection] = useState({ baseUrl, appId: undefined as string | undefined, screenshot: true, replay: false, fps: 'auto' as number | 'auto', revision: 0 });
  const [hostCapture, setHostCapture] = useState(true);
  const [replayEnabled, setReplayEnabled] = useState(false);
  const [replayFPS, setReplayFPS] = useState('auto');
  const [currentFPS, setCurrentFPS] = useState<number>();
  const [relayId, setRelayId] = useState('contact');
  const [message, setMessage] = useState('A message from my own form');
  const [email, setEmail] = useState('developer@example.test');
  const [skipScreenshot, setSkipScreenshot] = useState(false);
  const [overrideContext, setOverrideContext] = useState(false);
  const [status, setStatus] = useState('Ready');
  const [last, setLast] = useState('No receipt yet.');
  const [collected, setCollected] = useState<{ relayId: string; json: string }[]>([]);
  const [battery, setBattery] = useState('Unavailable');
  const [preview, setPreview] = useState<LocalReplayPreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewStatus, setPreviewStatus] = useState('No local video preview yet.');
  const [screenshot, setScreenshot] = useState<LocalScreenshot | null>(null);
  const [screenshotStatus, setScreenshotStatus] = useState('No screenshot yet.');
  const [canRetry, setCanRetry] = useState(false);
  const [ready, setReady] = useState(false);

  const clearPreview = () => {
    previewGeneration.current++;
    const previous = previewFile.current; previewFile.current = null;
    setPreview(null); setPreviewBusy(false); setPreviewStatus('No local video preview yet.');
    previewCleanup.current = previous?.release() ?? previewCleanup.current;
    return previewCleanup.current;
  };
  const clearScreenshot = () => {
    screenshotFile.current?.release(); screenshotFile.current = null; setScreenshot(null); setScreenshotStatus('No screenshot yet.');
  };
  useEffect(() => () => {
    previewGeneration.current++; const previous = previewFile.current; previewFile.current = null; void previous?.release();
    mediaGeneration.current++; screenshotFile.current?.release(); screenshotFile.current = null;
  }, []);

  useEffect(() => {
    let owner: ReturnType<typeof createReplayRecorder> | null = null;
    try { owner = connection.replay ? createReplayRecorder({ fps: connection.fps }) : null; recorder.current = owner; }
    catch (error) { recorder.current = null; setStatus(`Replay unavailable: ${String(error)}`); }
    return () => { owner?.destroy(); if (recorder.current === owner) recorder.current = null; };
  }, [connection]);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const update = () => setCurrentFPS(recorder.current?.currentFPS);
    const foreground = () => {
      clearInterval(timer); timer = undefined;
      if (AppState.currentState === 'active') { update(); timer = setInterval(update, 1000); }
      else setCurrentFPS(undefined);
    };
    foreground(); const listener = AppState.addEventListener('change', foreground);
    return () => { clearInterval(timer); listener.remove(); };
  }, [connection]);

  useEffect(() => {
    let owner: RelayClient;
    retry.current = null; setCanRetry(false); setReady(false);
    try {
      if (connection.replay && !recorder.current) throw new Error('Could not create the replay recorder. Check the native build.');
      owner = createRelayClient({ ...team, appId: connection.appId, relayId, baseUrl: connection.baseUrl, screenshot: connection.screenshot, context: context.current,
        ...(recorder.current ? { replay: recorder.current } : {}) });
    }
    catch (error) { client.current = null; setStatus(`Configuration error: ${String(error)}`); return; }
    client.current = owner; setReady(true); setStatus('Ready');
    return () => {
      owner.destroy(); for (const peer of temporaryClients.current.values()) peer.destroy(); temporaryClients.current.clear();
      for (const controller of controllers.current) controller.abort(); controllers.current.clear();
      if (client.current === owner) client.current = null;
    };
  }, [connection, relayId]);

  const showCollected = (relayId: string, json: string) => {
    setCollected(records => [{ relayId, json }, ...records].slice(0, 5));
    try {
      const level: unknown = JSON.parse(json).submission.device.batteryLevel;
      setBattery(typeof level === 'number' && Number.isFinite(level) && level >= 0 && level <= 1 ? `${Math.round(level * 100)}%` : 'Unavailable');
    } catch { setBattery('Unavailable'); }
  };
  const previewRecording = async (automatic = false) => {
    const owner = recorder.current; if (!owner || !automatic && previewBusy) return;
    const generation = ++previewGeneration.current;
    const previous = previewFile.current; previewFile.current = null; setPreview(null); setPreviewBusy(true);
    setPreviewStatus('Preparing a local video. No request is sent.');
    try {
      const borrowed = owner.preview();
      previewCleanup.current = previous?.release() ?? previewCleanup.current;
      await previewCleanup.current;
      const clip = await borrowed;
      if (generation !== previewGeneration.current || recorder.current !== owner) { clip.release(); return; }
      const copied = await keepReplayPreview(clip);
      if (generation !== previewGeneration.current || recorder.current !== owner) { await copied.release(); return; }
      previewFile.current = copied; setPreview(copied);
      setPreviewStatus(copied.omitted ? `Video unavailable: ${copied.omitted}` : `${copied.width} × ${copied.height} · ${(copied.durationMs / 1000).toFixed(1)} seconds · local only`);
    } catch (error) { if (generation === previewGeneration.current) setPreviewStatus(`Preview unavailable: ${String(error)}`); }
    finally { if (generation === previewGeneration.current) setPreviewBusy(false); }
  };
  const beginMedia = (allowed: boolean, isRetry = false) => {
    const generation = ++mediaGeneration.current; clearScreenshot();
    if (connection.replay && allowed) { if (!isRetry) void previewRecording(true); }
    else { void clearPreview(); setPreviewStatus(allowed ? 'Replay is not enabled.' : 'Capture disabled for this send.'); }
    setScreenshotStatus(connection.replay ? 'Replay replaces PNG capture.' : allowed ? 'Waiting for screenshot capture…' : 'Capture disabled for this send.');
    return generation;
  };
  const collectedWithMedia = (relayId: string, json: string, image: Parameters<NonNullable<RelaySendOptions['onCollected']>>[1], generation: number) => {
    showCollected(relayId, json);
    if (generation !== mediaGeneration.current) return;
    clearScreenshot();
    try {
      const copied = keepScreenshot(image);
      screenshotFile.current = copied ?? null; setScreenshot(copied ?? null);
      setScreenshotStatus(copied ? 'Captured app screen · local copy' : connection.replay ? 'Replay replaces PNG capture.' : 'Screenshot unavailable or disabled.');
    } catch (error) { setScreenshotStatus(`Screenshot preview unavailable: ${String(error)}`); }
  };
  const submit = async (data: unknown, saved?: Retry) => {
    const owner = client.current; if (!owner) return;
    const controller = new AbortController(); controllers.current.add(controller);
    retry.current = null; setCanRetry(false); setStatus(`Sending to ${relayId}…`);
    const screenshot = !skipScreenshot && (saved?.screenshot ?? true);
    const generation = beginMedia(connection.screenshot && screenshot, !!saved);
    const snapshotContext = saved?.context ?? (overrideContext ? { scope: 'one-send' } : { ...context.current });
    try {
      const options: RelaySendOptions = { signal: controller.signal, screenshot,
        onCollected: (json, image) => { if (client.current === owner) collectedWithMedia(relayId, json, image, generation); },
        ...(saved || overrideContext ? { context: snapshotContext } : {}), ...(saved ? { submissionId: saved.submissionId } : {}) };
      const receipt = await owner.send(data, options);
      if (client.current !== owner) return;
      setLast(JSON.stringify(receipt, null, 2)); setStatus(`Accepted: ${receipt.submissionId}`);
    } catch (error) {
      if (client.current !== owner) return;
      if (generation === mediaGeneration.current && !screenshotFile.current && !connection.replay) setScreenshotStatus('Screenshot unavailable or disabled.');
      if (error instanceof RelaySendError) {
        setStatus(`Error [${error.code}]: ${error.message} Submission: ${error.submissionId}`);
        setLast(`Submission ID: ${error.submissionId}`);
        if (!['invalid-data', 'invalid-options', 'destroyed', 'busy'].includes(error.code)) {
          retry.current = { data, submissionId: error.submissionId, screenshot, context: snapshotContext };
          setCanRetry(true);
        }
      } else setStatus(String(error));
    } finally { controllers.current.delete(controller); }
  };
  const custom = () => ({ message, email, count: 0, consent: false, tags: ['mobile', 'test'], optional: null });
  const circular = () => { const value: Record<string, unknown> = { screen: 'Checkout', password: 'synthetic-secret' }; value.self = value; return value; };
  const sendToTwoRelays = async () => {
    const owner = client.current; if (!owner) return;
    const peers = ['contact', 'diagnostic'].map(relayId => {
      let peer = temporaryClients.current.get(relayId);
      if (!peer) {
        peer = createRelayClient({ ...team, appId: connection.appId, relayId, baseUrl: connection.baseUrl, screenshot: connection.screenshot,
          context: context.current, ...(recorder.current ? { replay: recorder.current } : {}) });
        temporaryClients.current.set(relayId, peer);
      }
      return peer;
    });
    const controller = new AbortController(); controllers.current.add(controller);
    const generation = beginMedia(connection.screenshot && !skipScreenshot);
    retry.current = null; setCanRetry(false); setStatus('Sending to contact and diagnostic…');
    try {
      const receipts = await Promise.all(peers.map((peer, index) => peer.send(index ? new Error('Second relay') : custom(), {
        signal: controller.signal, screenshot: !skipScreenshot, context: overrideContext ? { scope: 'one-send' } : context.current,
        onCollected: (json, image) => { if (client.current === owner) collectedWithMedia(index ? 'diagnostic' : 'contact', json, image, generation); },
      })));
      if (client.current === owner) { setLast(JSON.stringify(receipts, null, 2)); setStatus(`Accepted: ${receipts[0].submissionId}`); }
    } catch (error) {
      if (client.current === owner) setStatus(error instanceof RelaySendError ? `Error [${error.code}]: ${error.message} Submission: ${error.submissionId}` : String(error));
    } finally {
      // Owners survive the receipt so background replay can finish. Cleanup retires them.
      controllers.current.delete(controller);
    }
  };
  return <View style={styles.page}><ScrollView testID="test.scroll" contentInsetAdjustmentBehavior="automatic"
    contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    <Text accessibilityRole="header" style={styles.title}>Relay · Expo</Text>
    <Text>{Platform.OS} · Developer-owned controls. The SDK displays nothing.</Text>
    <Text testID="test.status" selectable accessibilityLiveRegion="polite" style={styles.status}>{status}</Text>
    <Text testID="test.battery">Battery from latest collected diagnostics: {battery}</Text>
    <Text>Test server URL</Text>
    <TextInput accessibilityLabel="Test server URL" style={styles.input} value={baseUrl} onChangeText={setBaseUrl} autoCapitalize="none" autoCorrect={false} />
    <TextInput testID="test.appId" accessibilityLabel="App ID override (optional)" placeholder="App ID override (optional)" style={styles.input} value={appId} onChangeText={setAppId} autoCapitalize="none" autoCorrect={false} />
    <View style={styles.row}><Text>Allow screenshot or replay media</Text><Switch testID="test.hostScreenshot" accessibilityLabel="Allow screenshot or replay media" value={hostCapture} onValueChange={setHostCapture} /></View>
    <View style={styles.row}><Text>Record local replay (last 10 seconds)</Text><Switch testID="test.replay" accessibilityLabel="Record local replay" value={replayEnabled} onValueChange={setReplayEnabled} /></View>
    <Text>Replay FPS: auto (1–5) or a fixed number from 1 to 10</Text>
    <Text testID="test.currentFPS">{connection.fps === 'auto' ? 'Auto' : 'Fixed'} · {currentFPS === undefined ? 'Unavailable' : `${currentFPS} FPS`}</Text>
    <TextInput testID="test.replayFPS" accessibilityLabel="Replay FPS" style={styles.input} value={replayFPS} onChangeText={setReplayFPS} autoCapitalize="none" autoCorrect={false} />
    <Button title="Apply connection" onPress={() => {
      const fps = replayFPS.trim() === 'auto' ? 'auto' : Number(replayFPS);
      if (fps !== 'auto' && (!Number.isInteger(fps) || fps < 1 || fps > 10)) { setStatus('Use auto or a whole FPS from 1 to 10.'); return; }
      try {
        const validation = createRelayClient({ ...team, appId: appId.trim() || undefined, relayId, baseUrl: baseUrl.trim(), screenshot: false }); validation.destroy();
      } catch (error) { setStatus(`Configuration error: ${String(error)}`); return; }
      mediaGeneration.current++; clearScreenshot(); void clearPreview(); client.current?.destroy(); recorder.current?.destroy(); recorder.current = null; setCurrentFPS(undefined); setReady(false);
      setConnection({ baseUrl: baseUrl.trim(), appId: appId.trim() || undefined, screenshot: hostCapture, replay: replayEnabled, fps, revision: connection.revision + 1 });
    }} />
    <Button id="test.previewReplay" title="Preview recording" disabled={!ready || !connection.replay || previewBusy} onPress={() => { void previewRecording(); }} />
    <Button id="test.clearPreview" title="Clear preview" onPress={() => { void clearPreview(); }} />
    <Text testID="test.previewStatus">{previewStatus}</Text>
    {preview?.uri && <VideoPreview key={preview.uri} clip={preview} />}
    <Text testID="test.screenshotStatus">{screenshotStatus}</Text>
    {screenshot && <ScreenshotPreview key={screenshot.uri} uri={screenshot.uri} />}
    <Button title="Clear screenshot preview" onPress={() => { mediaGeneration.current++; clearScreenshot(); }} />
    <Button id="test.clearReplay" title="Clear replay history" onPress={() => { void clearPreview(); recorder.current?.clear(); setStatus('Replay history cleared.'); }} />
    <Button id="test.destroyReplay" title="Destroy replay recorder" onPress={() => { void clearPreview(); recorder.current?.destroy(); setCurrentFPS(undefined); setStatus('Recorder destroyed. Data still sends; Apply connection creates a new recorder.'); }} />
    <Text>Replay replaces PNG capture, has no audio or gestures, and stays local until Send. Replay video uploads after the event receipt.</Text>
    <Text>Relay ID</Text>
    <TextInput testID="test.relay" accessibilityLabel="Relay ID" style={styles.input} value={relayId} onChangeText={setRelayId} autoCapitalize="none" autoCorrect={false} />
    <View style={styles.choices}>{relays.map(id => <Button key={id} title={id} onPress={() => setRelayId(id)} />)}</View>
    <Text accessibilityRole="header" style={styles.heading}>My own form</Text>
    <TextInput testID="test.message" accessibilityLabel="Message" style={styles.input} multiline value={message} onChangeText={setMessage} />
    <TextInput accessibilityLabel="Email" style={styles.input} value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
    <View style={styles.row}><Text>Skip screenshot or replay for this send</Text><Switch testID="test.screenshot" accessibilityLabel="Skip screenshot or replay for this send" value={skipScreenshot} onValueChange={setSkipScreenshot} /></View>
    <View style={styles.row}><Text>Replace context for this send</Text><Switch accessibilityLabel="Replace context for this send" value={overrideContext} onValueChange={setOverrideContext} /></View>
    <Button id="test.send" title="Send form data" disabled={!ready} onPress={() => { void submit(custom()); }} />
    <Button id="test.diagnostic" title="Send an error" disabled={!ready} onPress={() => { void submit(Object.assign(new Error('Synthetic checkout error', { cause: new Error('Synthetic cause') }), { code: 'DEMO' })); }} />
    <Button title="Send a circular diagnostic" disabled={!ready} onPress={() => { void submit(circular()); }} />
    <Button title="Send special diagnostic values" disabled={!ready} onPress={() => { void submit({ missing: undefined, big: 123n, date: new Date(0), tags: new Set(['one']), bytes: new Uint8Array([1, 2]), notANumber: NaN }); }} />
    <Button title="Send an object with a URI" disabled={!ready} onPress={() => { void submit({ uri: 'file:///not-an-attachment', password: 'explicit form data' }); }} />
    <Button title="Send multipart text" disabled={!ready} onPress={() => { const form = new FormData(); form.append('message', message); form.append('tag', 'one'); form.append('tag', 'two'); void submit(form); }} />
    <Button id="test.files" title="Send multipart files" disabled={!ready} onPress={() => { if (controllers.current.size) return; try { void submit(fileFormData(message)); } catch (error) { setStatus(`Fixture error: ${String(error)}`); } }} />
    {Platform.OS !== 'web' && <Button title="Reject unreadable file" disabled={!ready} onPress={() => { const form = new FormData(); form.append('file', { uri: 'file:///relay-missing-fixture.txt', name: 'missing.txt', type: 'text/plain' } as unknown as Blob); void submit(form); }} />}
    <Button title="Reject reserved form field" disabled={!ready} onPress={() => { const form = new FormData(); form.append('_relay_metadata', 'reserved'); void submit(form); }} />
    <Button title="Reject oversized data" disabled={!ready} onPress={() => { void submit({ text: 'x'.repeat(65 * 1024) }); }} />
    <Button title="Send to two relays" disabled={!ready} onPress={() => { void sendToTwoRelays(); }} />
    <Button title="Test four-send limit" disabled={!ready} onPress={() => { for (let index = 0; index < 5; index++) void submit({ index }); }} />
    <Button id="test.cancel" title="Cancel active sends" onPress={() => { for (const controller of controllers.current) controller.abort(); }} />
    <Button id="test.retry" title="Retry same submission" disabled={!ready || !canRetry} onPress={() => { const saved = retry.current; if (saved) void submit(saved.data, saved); }} />
    <Button id="test.context" title="Replace context" disabled={!ready} onPress={() => { context.current = { userId: 'synthetic-user' }; client.current?.setContext(context.current); setStatus('Context replaced'); }} />
    <Button title="Reject invalid context" disabled={!ready} onPress={() => { try { client.current?.setContext({ invalid: NaN }); setStatus("Unexpected context acceptance"); } catch { setStatus("Invalid context rejected"); } }} />
    <Button title="Clear context" disabled={!ready} onPress={() => { context.current = {}; client.current?.clearContext(); setStatus('Context cleared'); }} />
    <Button id="test.destroy" title="Destroy client" onPress={() => { mediaGeneration.current++; clearScreenshot(); void clearPreview(); client.current?.destroy(); for (const peer of temporaryClients.current.values()) peer.destroy(); temporaryClients.current.clear(); client.current = null; retry.current = null; setCanRetry(false); setReady(false); setStatus('Destroyed. Apply connection to create another client.'); }} />
    <Text accessibilityRole="header" style={styles.heading}>Collected locally</Text>
    <Text>The last five prepared submissions appear before upload, even when the server is unavailable. Attachment contents and local attachment locations are excluded.</Text>
    <Button title="Clear local records" onPress={() => { setCollected([]); setBattery('Unavailable'); }} />
    <Text testID="test.collected" selectable style={styles.report}>{collected.length ? collected.map(record => `${record.relayId}\n${record.json}`).join('\n\n') : 'No local records yet.'}</Text>
    <Text accessibilityRole="header" style={styles.heading}>Delivery receipt</Text>
    <Text testID="test.report" selectable style={styles.report}>{last}</Text>
  </ScrollView></View>;
}
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#fff' },
  content: { padding: 24, paddingTop: 24 + (Platform.OS === 'android' ? StatusBar.currentHeight ?? 0 : 0), gap: 12 },
  title: { fontSize: 26, fontWeight: '600' }, heading: { fontSize: 18, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: { borderWidth: 1, borderColor: '#9aa4b2', padding: 10, color: '#172239' },
  button: { minHeight: 44, justifyContent: 'center', padding: 10, backgroundColor: '#1859a9' },
  buttonText: { color: '#fff', textAlign: 'center' }, disabled: { opacity: 0.4 },
  status: { padding: 12, backgroundColor: '#e9eef5', color: '#172239' },
  report: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 12, color: '#172239' },
});
