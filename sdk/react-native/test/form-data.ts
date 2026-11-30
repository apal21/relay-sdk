import { registerHooks } from 'node:module';

export const uriTransport = Symbol.for('relay.test.uriTransport');
export const runtime = globalThis as typeof globalThis & { [uriTransport]?: typeof fetch };
registerHooks({
  resolve(specifier, context, next) {
    return specifier === 'react-native/Libraries/Network/fetch' ? { url: 'relay-test:uri-transport', shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    return url === 'relay-test:uri-transport' ? { format: 'commonjs', shortCircuit: true, source: 'exports.fetch = (...args) => globalThis[Symbol.for("relay.test.uriTransport")](...args);' } : next(url, context);
  },
});

/** Mirrors RN's public part snapshot without loading native bindings in Node. */
export class URIFormData {
  parts: [string, unknown][] = [];
  append(name: string, value: unknown) { this.parts.push([name, value]); }
  getParts() {
    return this.parts.map(([fieldName, value]) => value && typeof value === 'object' && !Array.isArray(value)
      ? { ...value, fieldName, headers: {} } : { string: String(value), fieldName, headers: {} });
  }
}
