import React, { useEffect, useRef, useState } from 'react';
import { Button, ScrollView, StyleSheet, Text, View } from 'react-native';
import Feedback from '@feedback-sdk/react-native';

type Outcome = 'success' | 'failure' | 'pending';

export default function App() {
  const outcome = useRef<Outcome>('success');
  const [selected, setSelected] = useState<Outcome>('success');
  const [status, setStatus] = useState('Initializing native SDK…');
  const [ready, setReady] = useState(false);
  const [shake, setShake] = useState(false);
  useEffect(() => {
    const api = Feedback;
    let mounted = true;
    void api.initialize({
      context: { example: true },
      onSubmit: async (report, { signal }) => {
        const mode = outcome.current;
        await new Promise<void>((resolve, reject) => {
          const finish = () => {signal.removeEventListener('abort', abort);resolve();};
          const timer = mode === 'pending' ? undefined : setTimeout(finish, 700);
          const abort = () => {
            if (timer) clearTimeout(timer);
            if (mounted) setStatus('Host handler received cancellation.');
            reject(new Error('Cancelled'));
          };
          if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
        });
        if (mode === 'failure') {
          outcome.current = 'success';
          if (mounted) {setSelected('success');setStatus(`Rejected locally: ${report.id}. Retry will succeed.`);}
          throw new Error('Local example rejection');
        }
        if (mounted) setStatus(`Accepted locally: ${report.id}. Screenshot: ${report.screenshot ? 'included' : 'omitted'}.`);
      },
    }).then(() => { if (mounted) {setReady(true);setStatus('Ready. Nothing is uploaded.');} })
      .catch(error => { if (mounted) setStatus(String(error)); });
    return () => { mounted = false; void api.shutdown(); };
  }, []);
  const select = (value: Outcome) => {outcome.current=value;setSelected(value);};
  const open = (capture = true) => {void Feedback.open({screenshotEnabled:capture}).catch(error=>setStatus(String(error)));};
  return <ScrollView contentContainerStyle={styles.content}>
    <Text style={styles.title}>Feedback SDK example</Text>
    <Text>The native SDK owns the form and screenshot. This host uses only a local asynchronous callback.</Text>
    <Text accessibilityRole="header" style={styles.heading}>Submission outcome: {selected}</Text>
    <View style={styles.buttons}>
      <Button title="Succeed locally" onPress={()=>select('success')} />
      <Button title="Reject once; retry succeeds" onPress={()=>select('failure')} />
      <Button title="Wait until Close cancels" onPress={()=>select('pending')} />
    </View>
    <Button title="Open feedback" disabled={!ready} onPress={()=>open()} />
    <Button title="Open without screenshot" disabled={!ready} onPress={()=>open(false)} />
    <Button title={shake ? 'Disable shake' : 'Enable shake'} disabled={!ready} onPress={()=>{
      void Feedback.setShakeEnabled(!shake).then(()=>setShake(!shake)).catch(error=>setStatus(String(error)));
    }} />
    <Text selectable style={styles.status}>{status}</Text>
    <Text>Try failure followed by retry, screenshot removal, and Close while pending. iOS uses the explicit FeedbackSDKWindow host hook.</Text>
  </ScrollView>;
}
const styles=StyleSheet.create({
  content:{padding:24,paddingTop:80,gap:16},title:{fontSize:26,fontWeight:'600'},
  heading:{fontSize:18,fontWeight:'600'},buttons:{gap:8},status:{padding:12,backgroundColor:'#e9eef5',color:'#172239'},
});
