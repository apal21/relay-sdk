/// <reference types="vite/client" />
import { createFeedback, type FeedbackReport } from '../src/index';
import './style.css';

function element<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Missing example element: ${selector}`);
  return node;
}

const mode = element<HTMLSelectElement>('#callback-mode');
const screenshot = element<HTMLInputElement>('#include-screenshot');
const shortcut = element<HTMLInputElement>('#enable-shortcut');
const status = element<HTMLParagraphElement>('#example-status');
const output = element<HTMLPreElement>('#report-output');
let attempts = 0;
const draftAttempts = new Map<string, number>();

function describeReport(report: FeedbackReport): string {
  return JSON.stringify({
    ...report,
    screenshot: report.screenshot ? {
      mimeType: report.screenshot.mimeType,
      width: report.screenshot.width,
      height: report.screenshot.height,
      bytes: report.screenshot.blob.size,
    } : undefined,
  }, null, 2);
}

const feedback = createFeedback({
  appId: 'com.example.feedback-web',
  appVersion: '1.0.0',
  appBuild: 'local-example',
  context: { screen: 'example', account: { id: 'synthetic-user-123' } },
  onSubmit: async (report, { signal }) => {
    const attempt = ++attempts;
    const draftAttempt = (draftAttempts.get(report.id) ?? 0) + 1;
    draftAttempts.set(report.id, draftAttempt);
    const selectedMode = mode.value;
    output.textContent = describeReport(report);
    status.textContent = `Attempt ${attempt}: ${selectedMode === 'pending' ? 'waiting for cancellation' : 'submitting locally'}…`;

    await new Promise<void>((resolve, reject) => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const cancel = () => {
        if (timeout !== undefined) clearTimeout(timeout);
        signal.removeEventListener('abort', cancel);
        status.textContent = `Attempt ${attempt}: cancelled. The draft was discarded.`;
        reject(new DOMException('The feedback form was closed.', 'AbortError'));
      };

      if (signal.aborted) {
        cancel();
        return;
      }

      signal.addEventListener('abort', cancel, { once: true });
      if (selectedMode === 'pending') return;

      timeout = setTimeout(() => {
        signal.removeEventListener('abort', cancel);
        if (selectedMode === 'failure' && draftAttempt === 1) {
          status.textContent = `Attempt ${attempt}: rejected locally. The form keeps its text and report ID for retry.`;
          reject(new Error('Example failure: submit the preserved draft again to retry.'));
        } else {
          status.textContent = `Attempt ${attempt}: accepted locally. No server request was made.`;
          resolve();
        }
      }, 450);
    });
  },
});

async function open(withContext = false): Promise<void> {
  try {
    await feedback.open({
      screenshot: screenshot.checked,
      ...(withContext ? { context: { screen: 'one-opening-only', action: 'custom-button' } } : {}),
    });
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'The form could not be opened.';
  }
}

element<HTMLButtonElement>('#open-feedback').addEventListener('click', () => { void open(); });
element<HTMLButtonElement>('#open-with-context').addEventListener('click', () => { void open(true); });
element<HTMLButtonElement>('#open-at-bottom').addEventListener('click', () => { void open(); });

screenshot.addEventListener('change', () => {
  feedback.setScreenshotEnabled(screenshot.checked);
});

shortcut.addEventListener('change', () => {
  feedback.setShortcut(shortcut.checked ? { key: 'y', ctrl: true, shift: true } : null);
});

window.addEventListener('pagehide', (event) => {
  // A page restored from the back/forward cache retains this client instance.
  if (event.persisted) feedback.close();
  else feedback.destroy();
});

if (import.meta.hot) {
  import.meta.hot.dispose(() => feedback.destroy());
}
