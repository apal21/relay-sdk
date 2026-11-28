import React, { useEffect, useRef, useState } from 'react';
import { Button, Platform, ScrollView, StatusBar, StyleSheet, Switch, Text, View } from 'react-native';
import Feedback, { type FeedbackReport } from '@feedback-sdk/react-native';

type Outcome = 'success' | 'fail-once' | 'pending';

function wait(signal: AbortSignal, pending: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      if (timer !== undefined) clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(new Error('Submission cancelled'));
    };
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    if (!pending) timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, 700);
  });
}

// Keep only the descriptor after a callback finishes: the SDK deletes its temporary PNG.
function describe(report: FeedbackReport, active: boolean): string {
  const { screenshot, ...metadata } = report;
  return JSON.stringify({ ...metadata, ...(screenshot ? {
    screenshot: { mimeType: screenshot.mimeType, width: screenshot.width, height: screenshot.height,
      ...(active ? { uri: screenshot.uri } : { temporaryFile: 'released' }) },
  } : {}) }, null, 2);
}

export default function App() {
  const outcome = useRef<Outcome>('success');
  const failedReport = useRef<string | null>(null);
  const [selected, setSelected] = useState<Outcome>('success');
  const [ready, setReady] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [capture, setCapture] = useState(true);
  const [shake, setShake] = useState(false);
  const [status, setStatus] = useState('Initializing native SDK…');
  const [lastReport, setLastReport] = useState('No submission yet.');

  useEffect(() => {
    let mounted = true;
    void Feedback.initialize({
      context: { testApp: 'expo', platform: Platform.OS },
      screenshotEnabled: true,
      shakeEnabled: false,
      onSubmit: async (report, { signal }) => {
        const mode = outcome.current;
        if (mounted) {
          setLastReport(describe(report, true));
          setStatus(mode === 'pending' ? 'Host is waiting. Close the form to cancel.' : 'Local handler is pending…');
        }
        try {
          await wait(signal, mode === 'pending');
          if (mode === 'fail-once' && failedReport.current !== report.id) {
            failedReport.current = report.id;
            if (mounted) setStatus(`Rejected once: ${report.id}. Retry this report to succeed.`);
            throw new Error('Intentional local rejection');
          }
          if (mounted) setStatus(`Accepted locally: ${report.id}. Nothing was uploaded.`);
        } catch (error) {
          if (mounted && signal.aborted) setStatus(`Cancelled by native SDK: ${report.id}.`);
          throw error;
        } finally {
          if (mounted) setLastReport(describe(report, false));
        }
      },
    }).then(() => {
      if (mounted) { setReady(true); setStatus('Ready. Native SDK; local callback only.'); }
    }).catch(error => { if (mounted) setStatus(String(error)); });
    return () => {
      mounted = false;
      // The SDK serializes setup/cleanup, including React StrictMode's repeated effects.
      void Feedback.shutdown().catch(() => {});
    };
  }, []);

  const select = (mode: Outcome) => { outcome.current = mode; setSelected(mode); };
  const configure = async (setting: 'capture' | 'shake', enabled: boolean) => {
    setUpdating(true);
    try {
      if (setting === 'capture') { await Feedback.setScreenshotEnabled(enabled); setCapture(enabled); }
      else { await Feedback.setShakeEnabled(enabled); setShake(enabled); }
    } catch (error) { setStatus(String(error)); }
    finally { setUpdating(false); }
  };

  return <View style={styles.page}>
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
      <Text accessibilityRole="header" style={styles.title}>Feedback · Expo native</Text>
      <Text>{Platform.OS} · Expo 57 · React Native 0.86.3</Text>
      <Text>No server, upload, or media picker. The installed native SDK owns the feedback form.</Text>
      <Button title="Open feedback" disabled={!ready || updating} onPress={() => {
        void Feedback.open({ context: { testApp: 'expo', platform: Platform.OS, screen: 'test-controls' } })
          .catch(error => setStatus(String(error)));
      }} />
      <View style={styles.row}>
        <Text>Capture screenshot</Text>
        <Switch accessibilityLabel="Capture screenshot" value={capture} disabled={!ready || updating}
          onValueChange={value => { void configure('capture', value); }} />
      </View>
      <View style={styles.row}>
        <Text>Open on shake</Text>
        <Switch accessibilityLabel="Open on shake" value={shake} disabled={!ready || updating}
          onValueChange={value => { void configure('shake', value); }} />
      </View>
      <Text accessibilityRole="header" style={styles.heading}>Local outcome: {selected}</Text>
      <Button title="Accept locally" onPress={() => select('success')} />
      <Button title="Fail once per report" onPress={() => select('fail-once')} />
      <Button title="Wait until Close" onPress={() => select('pending')} />
      <Text selectable accessibilityLiveRegion="polite" style={styles.status}>{status}</Text>
      <Text accessibilityRole="header" style={styles.heading}>Last report</Text>
      <Text>PNG bytes stay native. Its temporary URI is displayed only while the callback is active.</Text>
      <Text selectable style={styles.report}>{lastReport}</Text>
    </ScrollView>
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#fff' },
  content: { padding: 24, paddingTop: 24 + (Platform.OS === 'android' ? StatusBar.currentHeight ?? 0 : 0), gap: 16 },
  title: { fontSize: 26, fontWeight: '600', color: '#172239' },
  heading: { fontSize: 18, fontWeight: '600', color: '#172239' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  status: { padding: 12, backgroundColor: '#e9eef5', color: '#172239' },
  report: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 12, color: '#172239' },
});
