import { createFeedback } from '@feedback-sdk/web';
import type { FeedbackReport } from '@feedback-sdk/web';
import './style.css';

const open = document.querySelector<HTMLButtonElement>('#open')!;
const outcome = document.querySelector<HTMLSelectElement>('#outcome')!;
const screenshot = document.querySelector<HTMLInputElement>('#screenshot')!;
const shortcut = document.querySelector<HTMLInputElement>('#shortcut')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;
const output = document.querySelector<HTMLPreElement>('#report')!;
let lastFailedReport: string | undefined;
let lastReport: string | undefined;
let attempt = 0;

function waitLocally(signal: AbortSignal, pending: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(signal.reason ?? new DOMException('Cancelled', 'AbortError'));
    };
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    if (!pending) timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, 700);
  });
}

function display(report: FeedbackReport): void {
  if (lastReport !== report.id) { lastReport = report.id; attempt = 0; }
  const { screenshot: image, ...metadata } = report;
  output.textContent = JSON.stringify({
    ...metadata,
    attempt: ++attempt,
    screenshot: image ? {
      mimeType: image.mimeType, width: image.width, height: image.height,
      bytes: image.blob.size,
    } : null,
  }, null, 2);
}

const feedback = createFeedback({
  appId: 'dev.feedback.test.web',
  appVersion: '0.1.0',
  appBuild: 'web-test-app',
  context: { screen: 'web-test-app', userId: 'synthetic-demo-user' },
  onSubmit: async (report, { signal }) => {
    const mode = outcome.value;
    display(report);
    status.textContent = mode === 'pending' ? 'Waiting locally. Close the SDK form to cancel.' : 'Running local callback…';
    try {
      await waitLocally(signal, mode === 'pending');
      if (mode === 'fail-once' && lastFailedReport !== report.id) {
        lastFailedReport = report.id;
        status.textContent = 'Local failure. Retry in the SDK form; the report ID should stay the same.';
        throw new Error('Intentional local test failure');
      }
      status.textContent = 'Accepted locally. No data was uploaded.';
    } catch (error) {
      if (signal.aborted) status.textContent = 'Cancelled locally. The pending handler observed Close.';
      throw error;
    }
  },
});

open.addEventListener('click', async () => {
  open.disabled = true;
  try {
    await feedback.open();
    status.textContent = 'Feedback form opened. Write a message, remove the image if desired, and submit.';
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
  } finally { open.disabled = false; }
});
screenshot.addEventListener('change', () => feedback.setScreenshotEnabled(screenshot.checked));
shortcut.addEventListener('change', () => feedback.setShortcut(shortcut.checked ? { key: 'y', ctrl: true, shift: true } : null));
window.addEventListener('pagehide', event => { if (!event.persisted) feedback.destroy(); });
