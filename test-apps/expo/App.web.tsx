import React, { useEffect, useRef, useState } from 'react';
import { createRelayClient, type RelayClient } from '@feedbackrelay/web';
import RelayDemo from './RelayDemo';

// This real browser form is app-owned. Its action submits without the SDK.
export default function App() {
  const client = useRef<RelayClient | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [enhanced, setEnhanced] = useState(false);
  const [status, setStatus] = useState('Plain HTML action: no SDK diagnostics or screenshot.');
  useEffect(() => {
    const owner = createRelayClient({ appId: 'app.feedbackrelay.test.expo.web', teamId: 'local-team', relayId: 'contact', publishableKey: 'pk_local_test', baseUrl: 'http://127.0.0.1:8787' });
    client.current = owner;
    return () => { owner.destroy(); client.current = null; };
  }, []);
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    if (!enhanced) return;
    event.preventDefault();
    if (!client.current || pending.current) return;
    const owner = client.current;
    const data = new FormData(event.currentTarget);
    for (const key of Array.from(data.keys())) if (key.startsWith('_relay_')) data.delete(key);
    const controller = new AbortController(); pending.current = controller;
    setStatus('Sending FormData with the web SDK…');
    try { const receipt = await owner.send(data, { signal: controller.signal }); if (client.current === owner) setStatus(`Accepted: ${receipt.submissionId}`); }
    catch (error) { if (client.current === owner) setStatus(String(error)); }
    finally { if (pending.current === controller) pending.current = null; }
  };
  return <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
    <form action="http://127.0.0.1:8787/v1/sdk/teams/local-team/relays/contact" method="post" encType="multipart/form-data" onSubmit={event => { void submit(event); }} style={{ padding: 24, flexShrink: 0 }}>
      <h1>HTML form action</h1>
      <input type="hidden" name="_relay_key" value="pk_local_test" />
      <input type="hidden" name="tags" value="mobile" /><input type="hidden" name="tags" value="web" />
      <label>Message <textarea name="message" defaultValue="Submitted through an HTML action" required /></label>
      <label>Email <input type="email" name="email" defaultValue="developer@example.test" /></label>
      <label>Files <input type="file" name="attachment" multiple /></label>
      <label><input type="checkbox" checked={enhanced} onChange={event => setEnhanced(event.target.checked)} />Enhance this form with the web SDK</label>
      <button type="submit">Submit browser form</button>
      <button type="button" onClick={() => pending.current?.abort()}>Cancel browser send</button>
      <p role="status">{status}</p>
    </form>
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}><RelayDemo /></div>
  </div>;
}
