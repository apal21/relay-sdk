import { registerHooks } from 'node:module';
import type { TestContext } from 'node:test';

export const uriTransport = Symbol.for('relay.test.uriTransport');
export const androidBridge = Symbol.for('relay.test.androidBridge');
export interface MultipartOptions { requestId: string; url: string; headers: Record<string, string>; timeoutMs: number; parts: [string, string | { uri: string; name: string; type: string; byteSize: number }][] }
export const runtime = globalThis as typeof globalThis & {
  [uriTransport]?: typeof fetch;
  [androidBridge]?: { uploadMultipart(options: string): Promise<string>; cancelMultipart(requestId: string): void };
};
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'react-native') return { url: 'relay-test:platform', shortCircuit: true };
    return specifier === 'react-native/Libraries/Network/fetch' ? { url: 'relay-test:uri-transport', shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'relay-test:platform') return { format: 'commonjs', shortCircuit: true, source: 'let sequence=0; exports.Platform = { OS: "android" }; exports.TurboModuleRegistry={get(){return {createId(){return "10000000-0000-4000-8000-"+String(++sequence).padStart(12,"0")},uploadMultipart(options){return globalThis[Symbol.for("relay.test.androidBridge")].uploadMultipart(options)},cancelMultipart(id){return globalThis[Symbol.for("relay.test.androidBridge")].cancelMultipart(id)}}}};' };
    return url === 'relay-test:uri-transport' ? { format: 'commonjs', shortCircuit: true, source: 'exports.fetch = (...args) => globalThis[Symbol.for("relay.test.uriTransport")](...args);' } : next(url, context);
  },
});
export const platform = require('react-native').Platform as { OS: 'android' | 'ios' };

export function installAndroidTransport(t: TestContext, transport: typeof fetch) {
  const pending = new Map<string, AbortController>();
  runtime[androidBridge] = {
    async uploadMultipart(value) {
      const options = JSON.parse(value) as MultipartOptions;
      const body = new URIFormData();
      for (const [name, part] of options.parts) body.append(name, part);
      const controller = new AbortController(); pending.set(options.requestId, controller);
      try {
        const response = await transport(options.url, { method: 'POST', headers: options.headers, body: body as unknown as BodyInit,
          signal: controller.signal, credentials: 'omit', redirect: 'error' });
        return JSON.stringify({ status: response.status, body: await response.text(), protocol: 'http/1.1' });
      } finally { pending.delete(options.requestId); }
    },
    cancelMultipart(requestId) { pending.get(requestId)?.abort(); },
  };
  t.after(() => { delete runtime[androidBridge]; });
}

/** Mirrors RN's public part snapshot without loading native bindings in Node. */
export class URIFormData {
  parts: [string, unknown][] = [];
  append(name: string, value: unknown) { this.parts.push([name, value]); }
  getParts() {
    return this.parts.map(([fieldName, value]) => value && typeof value === 'object' && !Array.isArray(value)
      ? { ...value, fieldName, headers: {} } : { string: String(value), fieldName, headers: {} });
  }
}
