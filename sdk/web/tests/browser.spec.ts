import { expect, test } from "@playwright/test";
import { createServer } from "node:http";
import type { BrowserFixture } from "./fixture";

let images: Buffer[];
let submissions: Record<string, unknown>[];
let parts: [string, string | { name: string; type: string; bytes: number[] }][];
let failUpload: boolean;
let settingsRequests: number;
let relayRequests: string[];
let serviceURL: string;
let videos: Buffer[];
let replayDescriptors: Record<string, unknown>[];
let requests: { path: string; method: string; origin: string | undefined; cookie: string | undefined; authorization: string | undefined; requestedHeaders: string | undefined }[];
let missingCorsPath: string | undefined;
const service = createServer((request, response) => {
  requests.push({ path: request.url!, method: request.method!, origin: request.headers.origin, cookie: request.headers.cookie,
    authorization: request.headers.authorization, requestedHeaders: request.headers["access-control-request-headers"] as string | undefined });
  if (request.url !== missingCorsPath) response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type,X-Relay-Key");
  response.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  if (request.method === "OPTIONS") { response.writeHead(204).end(); return; }
  if (request.url !== "/object" && request.url !== "/replay-object") expect(request.headers["x-relay-key"]).toBe("pk_browser_fixture");
  else expect(request.headers["x-relay-key"]).toBeUndefined();
  if (request.url !== "/object" && request.url !== "/replay-object") relayRequests.push(`${request.method} ${request.url}`);
  if (request.method === "GET") { settingsRequests++; response.setHeader("Content-Type", "application/json"); response.writeHead(405).end(); return; }
  const chunks: Buffer[] = [];
  request.on("data", chunk => chunks.push(chunk));
  request.on("end", () => { void (async () => {
    const bytes = Buffer.concat(chunks);
    const contentType = request.headers["content-type"] ?? "";
    if (contentType.startsWith("multipart/form-data")) expect(contentType).toMatch(/^multipart\/form-data;\s*boundary=.+/i);
    if (request.url === "/object" || request.url === "/replay-object") {
      if (failUpload) { response.writeHead(503).end(); return; }
      const fields = await new Response(bytes, { headers: { "Content-Type": contentType } }).formData();
      const file = fields.get("file") as File;
      if (request.url === "/replay-object") { expect(file.type).toBe("video/mp4"); videos.push(Buffer.from(await file.arrayBuffer())); }
      else { expect(file.type).toBe("image/png"); images.push(Buffer.from(await file.arrayBuffer())); }
      response.writeHead(204).end(); return;
    }
    let body: Record<string, unknown>;
    if (contentType.startsWith("multipart/form-data")) {
      const form = await new Response(bytes, { headers: { "Content-Type": contentType } }).formData();
      body = JSON.parse(form.get("_relay_metadata") as string);
      for (const [name, value] of form) if (name !== "_relay_metadata") parts.push([name, typeof value === "string" ? value : { name: value.name, type: value.type, bytes: Array.from(new Uint8Array(await value.arrayBuffer())) }]);
    } else body = JSON.parse(bytes.toString());
    response.setHeader("Content-Type", "application/json");
    if (request.url?.endsWith("/replays")) {
      replayDescriptors.push(body);
      response.end(JSON.stringify(body.omitted ? { id: "browser-replay", status: "omitted" } : { id: "browser-replay", status: "pending", upload: { url: `${serviceURL}/replay-object`, fields: { key: "clip.mp4" } } })); return;
    }
    if (request.url?.endsWith("/replays/browser-replay/complete")) { expect(body).toEqual({}); response.end(JSON.stringify({ id: "browser-replay", status: "ready" })); return; }
    if (request.url?.endsWith("/uploads")) {
      response.end(JSON.stringify({ uploadId: "browser-upload", url: `${serviceURL}/object`, fields: { key: "capture.png" }, expiresAt: "2026-12-01T00:00:00Z" })); return;
    }
    submissions.push(body);
    response.end(JSON.stringify({ receipt: { id: "accepted", submissionId: body.submissionId, receivedAt: "2026-11-30T00:00:00Z" } }));
  })().catch(() => { response.writeHead(500).end(); }); });
});
test.beforeAll(async () => {
  await new Promise<void>(resolve => service.listen(0, "127.0.0.1", resolve));
  const address = service.address();
  if (!address || typeof address === "string") throw new Error("Service fixture has no address.");
  serviceURL = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => { service.closeAllConnections(); await new Promise<void>(resolve => service.close(() => resolve())); });

test.beforeEach(async ({ page }) => {
  requests = []; missingCorsPath = undefined;
  images = []; videos = []; replayDescriptors = []; submissions = []; parts = []; settingsRequests = 0; relayRequests = []; failUpload = false;
  await page.goto(`/tests/fixture.html?baseUrl=${encodeURIComponent(serviceURL)}`); await page.waitForFunction(() => Boolean(window.fixture));
});

for (const host of ["localhost", "127.0.0.1"]) for (const entry of ["web", "react-native-web"] as const) for (const multipart of [false, true]) {
  test(`cross-origin ${multipart ? "multipart" : "JSON"} and PNG from ${host} using ${entry}`, async ({ page, baseURL }) => {
    const address = new URL("/tests/fixture.html", baseURL); address.hostname = host;
    address.searchParams.set("baseUrl", serviceURL);
    await page.context().addCookies([{ name: "relay_cors_fixture", value: "must-not-be-sent", url: serviceURL, httpOnly: true, sameSite: "Lax" }]);
    expect((await page.context().cookies(serviceURL)).some(cookie => cookie.name === "relay_cors_fixture")).toBe(true);
    await page.goto(address.href); await page.waitForFunction(() => Boolean(window.fixture));
    await page.evaluate(async ({ entry, multipart }) => {
      const client = entry === "web" ? window.fixture.createClient("cors") : window.fixture.createReactNativeClient("cors");
      const values = new FormData(); values.append("message", "Cross-origin"); values.append("file", new File(["hello"], "note.txt", { type: "text/plain" }));
      try { await client.send(multipart ? values : { message: "Cross-origin" }); }
      finally { client.destroy(); }
    }, { entry, multipart });
    expect(submissions).toHaveLength(1); expect(images).toHaveLength(1);
    expect(requests.every(request => request.origin === address.origin && !request.cookie && !request.authorization)).toBe(true);
    expect(requests.some(request => request.method === "OPTIONS" && request.requestedHeaders?.includes("x-relay-key"))).toBe(true);
    if (multipart) expect(parts).toEqual([["message", "Cross-origin"], ["file", { name: "note.txt", type: "text/plain", bytes: [104, 101, 108, 108, 111] }]]);
    else expect(submissions[0]!.data).toEqual({ message: "Cross-origin" });
  });
}

test("a server missing upload CORS rejects cleanly without finalizing or retrying", async ({ page }) => {
  missingCorsPath = "/object";
  const error = await page.evaluate(async () => {
    try { await window.fixture.client.send("Selected screenshot"); return undefined; }
    catch (error) { return { code: (error as { code: string }).code, submissionId: (error as { submissionId: string }).submissionId }; }
  });
  expect(error).toMatchObject({ code: "delivery", submissionId: expect.stringMatching(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i) });
  expect(images).toHaveLength(1); expect(submissions).toHaveLength(0);
  expect(requests.filter(request => request.path === "/object" && request.method === "POST")).toHaveLength(1);
});

test("sends custom forms and multiple relays without UI or automatic event listeners", async ({ page }) => {
  await page.evaluate(async () => {
    const values = new FormData(); values.append("topic", "one"); values.append("topic", "two"); values.append("count", "0");
    await window.fixture.client.send(values, { screenshot: false });
    const other = window.fixture.createClient("other");
    try { await other.send({ count: 0, active: false }, { screenshot: false }); } finally { other.destroy(); }
  });
  expect(submissions[0]).not.toHaveProperty("data");
  expect(parts).toEqual([["topic", "one"], ["topic", "two"], ["count", "0"]]);
  expect(submissions[1]!.data).toEqual({ count: 0, active: false });
  expect(relayRequests).toEqual([
    "POST /v1/sdk/teams/browser-fixture/relays/contact",
    "POST /v1/sdk/teams/browser-fixture/relays/other",
  ]);
  expect(submissions[0]).toMatchObject({ schemaVersion: 2, kind: "data", sdk: { name: "@feedbackrelay/web" }, app: { id: "com.example.browser-fixture" } });
  await page.keyboard.press("Control+Alt+h"); await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(images).toHaveLength(0);
});

test("contains ignored send failures without converting awaited failures into success", async ({ page }) => {
  const result = await page.evaluate(async () => {
    let unhandled = 0;
    const onUnhandled = () => { unhandled++; };
    window.addEventListener("unhandledrejection", onUnhandled);
    const pending = window.fixture.client.send("x".repeat(64 * 1024));
    try {
      for (let turn = 0; turn < 2; turn++) await new Promise(resolve => setTimeout(resolve, 0));
      try { await pending; return { unhandled, code: "unexpected-success" }; }
      catch (error) { return { unhandled, code: (error as { code: string }).code }; }
    } finally { window.removeEventListener("unhandledrejection", onUnhandled); }
  });
  expect(result).toEqual({ unhandled: 0, code: "invalid-data" });
  expect(settingsRequests).toBe(0); expect(submissions).toHaveLength(0);
});

test("sends repeated binary files and direct Blobs without converting them to JSON", async ({ page }) => {
  await page.evaluate(async () => {
    const form = new FormData(); form.append("topic", "one"); form.append("topic", "two");
    form.append("attachments", new File([new Uint8Array([0, 255, 1])], "first.bin", { type: "application/octet-stream" }));
    form.append("attachments", new File(["hello"], "second.txt", { type: "text/plain" }));
    await window.fixture.client.send(form);
    if (form.has("_relay_metadata")) throw new Error("The caller's FormData was modified.");
    await window.fixture.client.send(new Blob([new Uint8Array([2, 0, 254])], { type: "application/octet-stream" }), { screenshot: false });
  });
  expect(parts).toEqual([
    ["topic", "one"], ["topic", "two"],
    ["attachments", { name: "first.bin", type: "application/octet-stream", bytes: [0, 255, 1] }],
    ["attachments", { name: "second.txt", type: "text/plain", bytes: [104, 101, 108, 108, 111] }],
    ["file", { name: "blob", type: "application/octet-stream", bytes: [2, 0, 254] }],
  ]);
  expect(submissions).toHaveLength(2); expect(submissions.every(value => value.kind === "data" && !("data" in value))).toBe(true);
  expect(submissions[0]).toHaveProperty("screenshot"); expect(submissions[0]!.uploadId).toBe("browser-upload");
  expect(submissions[1]).not.toHaveProperty("screenshot"); expect(images).toHaveLength(1);
});

test("preserves browser-encoded backslashes and quotes in multipart field and file names", async ({ page }) => {
  await page.evaluate(async () => {
    const form = new FormData();
    for (const name of ['slash\\name', 'trailing\\', 'paired\\\\name', 'quoted"name']) form.append(name, "text");
    for (const name of ['part\\name.txt', 'trailing\\', 'paired\\\\name.txt', 'quoted"name.txt']) form.append("attachment", new File(["x"], name, { type: "text/plain" }));
    await window.fixture.client.send(form, { screenshot: false });
  });
  expect(parts).toEqual([
    ...['slash\\name', 'trailing\\', 'paired\\\\name', 'quoted"name'].map(name => [name, "text"]),
    ...['part\\name.txt', 'trailing\\', 'paired\\\\name.txt', 'quoted"name.txt'].map(name => ["attachment", { name, type: "text/plain", bytes: [120] }]),
  ]);
});

test("automatically normalizes unusual values but rejects oversized JSON before networking", async ({ page }) => {
  const rejected = await page.evaluate(async () => {
    const circular: Record<string, unknown> = { value: 42 }; circular.self = circular;
    await window.fixture.client.send(circular, { screenshot: false });
    await window.fixture.client.send({ secret: "Exact JSON" }, { screenshot: false });
    try { await window.fixture.client.send("x".repeat(64 * 1024)); }
    catch (error) { return (error as { code: string }).code; }
  });
  expect(rejected).toBe("invalid-data"); expect(submissions).toHaveLength(2); expect(settingsRequests).toBe(0);
  expect(submissions[0]).toMatchObject({ kind: "diagnostic", data: { type: "object", value: { value: 42, self: { $ref: "#" } } } });
  expect(submissions[1]).toMatchObject({ kind: "data", data: { secret: "Exact JSON" } });
});

test("preserves ordinary JSON, context, options and native errors from a same-origin iframe", async ({ page }) => {
  await page.evaluate(async () => {
    const frame = document.createElement("iframe"); document.body.append(frame);
    try {
      const realm = frame.contentWindow as Window & typeof globalThis;
      await window.fixture.client.send(realm.JSON.parse('{"secret":"explicit value"}'), realm.JSON.parse('{"screenshot":false,"context":{"userId":"iframe-user"}}'));
      await window.fixture.client.send(new realm.DOMException("Foreign browser failure", "AbortError"), { screenshot: false });
    } finally { frame.remove(); }
  });
  expect(submissions[0]).toMatchObject({ kind: "data", data: { secret: "explicit value" }, context: { userId: "iframe-user" } });
  expect(submissions[1]).toMatchObject({ kind: "diagnostic", data: { type: "error", value: { name: "AbortError", message: "Foreign browser failure", code: 20 } } });
  expect(images).toHaveLength(0);
});

test("captures current browser diagnostics and normalizes circular errors", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  const opening = await page.evaluate(async () => {
    document.documentElement.dir = "rtl";
    const input: Record<string, unknown> = { error: new Error("Checkout failed", { cause: new Error("Offline") }), password: "private" }; input.self = input;
    const expected = { hardwareConcurrency: navigator.hardwareConcurrency, maxTouchPoints: navigator.maxTouchPoints, secureContext: isSecureContext, screenWidth: screen.width };
    await window.fixture.client.send(input, { screenshot: false });
    Object.defineProperty(navigator, "hardwareConcurrency", { configurable: true, get() { throw new Error("Unavailable"); } });
    await window.fixture.client.send({}, { screenshot: false }); return expected;
  });
  expect(submissions[0]).toMatchObject({ device: { ...opening, appearance: "dark", reducedMotion: true, layoutDirection: "rtl" }, data: { type: "object", value: { error: { message: "Checkout failed", cause: { message: "Offline" } }, self: { $ref: "#" }, password: { $type: "redacted" } } } });
  expect(submissions[1]!.device).not.toHaveProperty("hardwareConcurrency");
});

test("captures the viewport, excludes private/password content and preserves the live page", async ({ page }) => {
  await page.evaluate(() => window.fixture.client.send({ message: "Captured" }));
  expect(images).toHaveLength(1);
  const result = await page.evaluate(async bytes => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
    const canvas = document.createElement("canvas"); canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext("2d")!; context.drawImage(bitmap, 0, 0); bitmap.close();
    const pixel = (x: number, y: number) => Array.from(context.getImageData(x, y, 1, 1).data).slice(0, 3);
    return { width: canvas.width, height: canvas.height, viewport: [innerWidth, innerHeight], public: pixel(40, 30), private: pixel(40, 90), password: pixel(40, 150),
      liveColor: getComputedStyle(document.querySelector("#private")!).backgroundColor, livePassword: document.querySelector<HTMLInputElement>("#password")!.value };
  }, Array.from(images[0]!));
  expect([result.width, result.height]).toEqual(result.viewport); expect(result.public).toEqual([0, 180, 0]);
  expect(result.private).not.toEqual([240, 0, 0]); expect(result.password).not.toEqual([240, 0, 0]);
  expect(result.liveColor).toBe("rgb(240, 0, 0)"); expect(result.livePassword).toBe("never-send-password");
  expect(submissions[0]!.screenshot).toMatchObject({ mimeType: "image/png", width: result.width, height: result.height, byteSize: images[0]!.length });
  expect(Object.keys(submissions[0]!.screenshot as object).sort()).toEqual(["byteSize", "height", "mimeType", "width"]);
});

test("captures the current scroll position and fixed content without a full-page image", async ({ page }) => {
  await page.evaluate(() => scrollTo(0, 950)); await expect.poll(() => page.evaluate(() => scrollY)).toBe(950);
  await page.evaluate(() => window.fixture.client.send("Scrolled"));
  const result = await page.evaluate(async bytes => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
    const canvas = document.createElement("canvas"); canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext("2d")!; context.drawImage(bitmap, 0, 0); bitmap.close();
    const pixel = (x: number, y: number) => Array.from(context.getImageData(x, y, 1, 1).data).slice(0, 3);
    return { dimensions: [canvas.width, canvas.height], viewport: [innerWidth, innerHeight], scroll: scrollY, public: pixel(40, 60), fixed: pixel(220, 30) };
  }, Array.from(images[0]!));
  expect(result.dimensions).toEqual(result.viewport); expect(result.scroll).toBe(950); expect(result.public).toEqual([0, 180, 0]); expect(result.fixed).toEqual([0, 0, 180]);
});

test.describe("CSSOM screenshot styles", () => {
  test.use({ viewport: { width: 384, height: 751 }, deviceScaleFactor: 2 });
  for (const entry of ["web", "react-native-web"] as const) for (const theme of ["dark", "light"] as const) for (const stylesheet of ["static", "external", "runtime", "updated", "deleted"] as const) {
    test(`preserves ${stylesheet} styles and local/uploaded pixels for ${entry} in ${theme} mode`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.route("**/fixture-external.css", route => route.fulfill({ contentType: "text/css", body:
        ":root{--fixture-panel:rgb(35,80,150);--fixture-text:white}@media(min-width:300px){.fixture-cssom-panel{background-color:var(--fixture-panel)}}.fixture-cssom-white{color:var(--fixture-text)}" }));
      const collected = await page.evaluate(async ({ entry, theme, stylesheet }) => {
        document.body.style.backgroundColor = theme === "dark" ? "black" : "white";
        const style = document.createElement("style");
        const defaults = [".fixture-cssom-view{background-color:transparent}", ".fixture-cssom-text{color:black}"];
        const original = defaults.join("");
        const rules = [".fixture-cssom-panel{background-color:rgb(35,80,150)}", ".fixture-cssom-white{color:white}"];
        style.textContent = stylesheet === "static" ? original + rules.join("") : stylesheet === "runtime" ? "" : original;
        document.head.append(style);
        if (stylesheet === "external") {
          const link = document.createElement("link"); link.rel = "stylesheet"; link.href = "/fixture-external.css";
          const loaded = new Promise<void>((resolve, reject) => { link.onload = () => resolve(); link.onerror = () => reject(new Error("Stylesheet failed to load.")); });
          document.head.append(link); await loaded;
        } else if (stylesheet !== "static") {
          if (stylesheet === "runtime") for (const rule of defaults) style.sheet!.insertRule(rule, style.sheet!.cssRules.length);
          for (const rule of rules) style.sheet!.insertRule(rule, style.sheet!.cssRules.length);
        }
        let removed: HTMLStyleElement | undefined;
        if (stylesheet === "deleted") {
          removed = document.createElement("style");
          removed.textContent = ".fixture-cssom-panel{background-color:red}.fixture-cssom-white{color:black}";
          document.head.append(removed);
          while (removed.sheet!.cssRules.length) removed.sheet!.deleteRule(0);
        }
        const state = () => ({ text: style.textContent, rules: Array.from(style.sheet!.cssRules, rule => rule.cssText),
          removed: removed && { text: removed.textContent, rules: removed.sheet!.cssRules.length } });
        const before = state();
        const panel = document.createElement("div"); panel.className = "fixture-cssom-view fixture-cssom-panel";
        panel.style.cssText = "position:fixed;left:20px;top:240px;width:300px;height:100px;padding:20px;box-sizing:border-box";
        const label = document.createElement("span"); label.className = "fixture-cssom-text fixture-cssom-white";
        label.style.cssText = "display:block;font:24px Arial"; label.textContent = "Continue with Apple";
        panel.append(label); document.body.append(panel);
        const client = entry === "web" ? window.fixture.createClient("cssom") : window.fixture.createReactNativeClient("cssom");
        let local: Blob | undefined;
        try {
          await client.send({ message: "Styled capture" }, { onCollected: (_json, image) => { if (image instanceof Blob) local = image; } });
          if (!local) throw new Error("No local screenshot collected.");
          return { bytes: Array.from(new Uint8Array(await local.arrayBuffer())), before,
            after: state(),
            color: getComputedStyle(label).color, background: getComputedStyle(panel).backgroundColor };
        } finally { client.destroy(); }
      }, { entry, theme, stylesheet });
      expect(images).toHaveLength(1);
      expect(images[0]!.equals(Buffer.from(collected.bytes))).toBe(true);
      expect(collected.after).toEqual(collected.before);
      expect(collected).toMatchObject({ color: "rgb(255, 255, 255)", background: "rgb(35, 80, 150)" });
      const pixels = await page.evaluate(async bytes => {
        const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
        const canvas = document.createElement("canvas"); canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext("2d")!; context.drawImage(bitmap, 0, 0); bitmap.close();
        const background = Array.from(context.getImageData(50, 490, 1, 1).data).slice(0, 3);
        const text = context.getImageData(80, 520, 520, 60).data;
        let white = 0;
        for (let i = 0; i < text.length; i += 4) if (text[i]! > 220 && text[i + 1]! > 220 && text[i + 2]! > 220) white++;
        return { background, white, width: canvas.width, height: canvas.height };
      }, Array.from(images[0]!));
      expect(pixels).toMatchObject({ background: [35, 80, 150], width: 768, height: 1502 });
      expect(pixels.white).toBeGreaterThan(100);
    });
  }
});

const layouts = [
  { name: "responsive landing page", direction: "ltr", css:
    ".layout{display:flex;gap:16px}.surface{background:rgb(35,80,150);padding:24px;flex:1}@media(max-width:600px){.layout{flex-direction:column}}",
    html: '<main class="layout"><section class="surface"><h1>Build your first project</h1><p>A responsive landing page.</p><button>Get started</button></section><article class="surface"><h2>Simple setup</h2><p>Works on phones and desktops.</p></article></main>' },
  { name: "grid dashboard and form", direction: "ltr", css:
    ".layout{display:grid;grid-template-columns:160px 1fr;gap:16px}.surface{background:rgb(35,80,150);padding:24px}@media(max-width:600px){.layout{grid-template-columns:1fr}}",
    html: '<main class="layout"><nav class="surface">Overview<br>Activity</nav><section class="surface"><h1>Account settings</h1><form><label>Display name <input value="Example"></label><button>Save</button></form></section></main>' },
  { name: "RTL article with sidebar", direction: "rtl", css:
    ".layout{display:flex;gap:16px;align-items:flex-start}.surface{background:rgb(35,80,150);padding:24px;flex:1}article{font-family:serif;line-height:1.6}aside{font-family:monospace}@media(max-width:600px){.layout{display:block}.surface{margin-bottom:16px}}",
    html: '<main class="layout"><article class="surface"><h1>دليل البدء</h1><p>محتوى الصفحة مع اتجاه النص من اليمين إلى اليسار.</p></article><aside class="surface"><h2>Contents</h2><a href="#intro">Introduction</a></aside></main>' },
];
for (const layout of layouts) for (const width of [384, 1000]) {
  test(`captures a ${layout.name} at ${width}px without changing its layout`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const points = await page.evaluate(layout => {
      document.documentElement.dir = layout.direction;
      document.body.innerHTML = layout.html;
      const style = document.createElement("style");
      style.textContent = `html,body{min-height:100%;margin:0}body{padding:20px;background:white}.surface{color:white;border-radius:12px}a{color:white}${layout.css}`;
      document.head.append(style);
      return Array.from(document.querySelectorAll(".surface"), element => {
        const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height };
      });
    }, layout);
    await page.evaluate(() => window.fixture.client.send("Layout capture"));
    expect(images).toHaveLength(1);
    const result = await page.evaluate(async ({ bytes, points }) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
      const canvas = document.createElement("canvas"); canvas.width = bitmap.width; canvas.height = bitmap.height;
      const context = canvas.getContext("2d")!; context.drawImage(bitmap, 0, 0); bitmap.close();
      const colors = points.map(({ x, y }) => Array.from(context.getImageData(Math.floor(x + 16), Math.floor(y + 16), 1, 1).data).slice(0, 3));
      const bounds = Array.from(document.querySelectorAll(".surface"), element => {
        const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height };
      });
      return { colors, bounds, width: canvas.width, height: canvas.height };
    }, { bytes: Array.from(images[0]!), points });
    expect(result.colors).toEqual(points.map(() => [35, 80, 150]));
    expect(result.bounds).toEqual(points); expect([result.width, result.height]).toEqual([width, 800]);
  });
}

test("excludes private custom elements, slots and iframe content", async ({ page }) => {
  await page.evaluate(async () => {
    customElements.define("fixture-secret", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = '<div style="height:40px;background:rgb(240,0,0)">Private</div>'; } });
    for (const [top, attribute] of [[220, "data-relay-private"], [280, "class"]] as const) {
      const secret = document.createElement("fixture-secret"); secret.setAttribute(attribute, attribute === "class" ? "fixture-private" : "");
      secret.style.cssText = `position:absolute;display:block;left:20px;top:${top}px;width:120px;height:40px`; document.body.append(secret);
    }
    const frame = document.createElement("iframe"); frame.style.cssText = "position:absolute;left:20px;top:340px;width:120px;height:40px;border:0";
    const loaded = new Promise<void>(resolve => { frame.onload = () => resolve(); });
    frame.srcdoc = '<style>html,body{margin:0}</style><div style="height:40px;background:rgb(240,0,0)">Private frame</div>'; document.body.append(frame); await loaded;
    const host = document.createElement("div"); host.style.cssText = "position:absolute;left:20px;top:400px;width:120px;height:40px;background:rgb(240,0,0)";
    host.attachShadow({ mode: "open" }).innerHTML = '<slot data-relay-private></slot>'; host.append("Private text"); document.body.append(host);
    await window.fixture.client.send({});
  });
  const pixels = await page.evaluate(async bytes => {
    const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
    const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext("2d")!; context.drawImage(image, 0, 0); image.close();
    return [230, 290, 350, 410].map(y => Array.from(context.getImageData(40, y, 1, 1).data).slice(0, 3));
  }, Array.from(images[0]!));
  expect(pixels).toEqual(Array(4).fill([240, 240, 240])); expect(await page.locator("fixture-secret").count()).toBe(2);
});

test("honors screenshot restrictions and does not finalize after an upload failure", async ({ page }) => {
  await page.evaluate(() => window.fixture.client.send({}, { screenshot: false })); expect(images).toHaveLength(0);
  failUpload = true;
  const failed = await page.evaluate(async () => { try { await window.fixture.client.send({ message: "retry" }); } catch (error) { const value = error as { code: string; submissionId: string }; return { code: value.code, submissionId: value.submissionId }; } });
  expect(failed?.code).toBe("delivery"); expect(submissions).toHaveLength(1);
  failUpload = false;
  await page.evaluate(id => window.fixture.client.send({ message: "retry" }, { submissionId: id!, screenshot: false }), failed!.submissionId);
  expect(submissions[1]!.submissionId).toBe(failed!.submissionId); expect(submissions[1]).not.toHaveProperty("screenshot");
});

test("uploads a real, privacy-filtered MP4 after the event and keeps the receipt unchanged", async ({ page }) => {
  const supported = await page.evaluate(async () => {
    if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") return false;
    const scale = Math.min(1, 720 / Math.max(innerWidth, innerHeight));
    const width = Math.floor(innerWidth * scale / 2) * 2, height = Math.floor(innerHeight * scale / 2) * 2;
    try { return (await VideoEncoder.isConfigSupported({ codec: "avc1.42E01F", width, height, bitrate: 500_000, framerate: 1, latencyMode: "realtime", hardwareAcceleration: "prefer-hardware", avc: { format: "avc" } })).supported; }
    catch { return false; }
  });
  await page.evaluate(() => {
    const replay = window.fixture.createReplayRecorder({ fps: 1 });
    const client = window.fixture.createClient("video", { replay });
    Object.assign(window, { replayCheck: { replay, client } });
  });
  try {
    if (supported) await page.waitForTimeout(3_000);
    else await expect.poll(() => page.evaluate(() => (window as unknown as {
      replayCheck: { replay: { currentFPS: number | undefined } };
    }).replayCheck.replay.currentFPS)).toBeUndefined();
    const receipt = await page.evaluate(() => (window as unknown as { replayCheck: { client: BrowserFixture["client"] } }).replayCheck.client.send({ message: "video" }));
    expect(Object.keys(receipt).sort()).toEqual(["id", "receivedAt", "submissionId"]);
    expect(submissions).toHaveLength(1); expect(submissions[0]).not.toHaveProperty("screenshot"); expect(images).toHaveLength(0); expect(settingsRequests).toBe(0);
    await expect.poll(() => replayDescriptors.length).toBe(1);
    expect(relayRequests[0]).toBe("POST /v1/sdk/teams/browser-fixture/relays/video");
    if (!supported) { expect(replayDescriptors[0]).toHaveProperty("omitted", "unsupported"); return; }
    await expect.poll(() => videos.length).toBe(1);
    await expect.poll(() => relayRequests.some(url => url.endsWith("/replays/browser-replay/complete"))).toBe(true);
    const decoded = await page.evaluate(async bytes => {
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "video/mp4" }));
      const video = document.createElement("video"); video.muted = true; video.preload = "auto";
      try {
        const loaded = new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error("MP4 could not be decoded")); });
        video.src = url; await loaded;
        const canvas = document.createElement("canvas"); canvas.width = video.videoWidth; canvas.height = video.videoHeight;
        const context = canvas.getContext("2d")!; context.drawImage(video, 0, 0);
        const scale = canvas.width / innerWidth;
        const pixel = (x: number, y: number) => Array.from(context.getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1).data).slice(0, 3);
        return { width: video.videoWidth, height: video.videoHeight, duration: video.duration, public: pixel(40, 30), private: pixel(40, 90), password: pixel(40, 150) };
      } finally { video.removeAttribute("src"); video.load(); URL.revokeObjectURL(url); }
    }, Array.from(videos[0]!));
    expect(Math.max(decoded.width, decoded.height)).toBeLessThanOrEqual(720); expect(decoded.duration).toBeGreaterThan(0); expect(decoded.duration).toBeLessThanOrEqual(10);
    expect(decoded.public[1]).toBeGreaterThan(decoded.public[0]! + 100);
    expect(decoded.private[0]! - decoded.private[1]!).toBeLessThan(100); expect(decoded.password[0]! - decoded.password[1]!).toBeLessThan(100);
    const descriptor = replayDescriptors[0]!.video as { durationMs: number; startedBeforeEventMs: number; endedBeforeEventMs: number; byteSize: number };
    expect(descriptor.byteSize).toBe(videos[0]!.length); expect(descriptor.durationMs).toBe(descriptor.startedBeforeEventMs - descriptor.endedBeforeEventMs);
  } finally {
    await page.evaluate(() => { const value = (window as unknown as { replayCheck: { client: BrowserFixture["client"]; replay: { destroy(): void } } }).replayCheck; value.client.destroy(); value.replay.destroy(); });
  }
});

test("plain cross-origin HTML forms submit with JavaScript disabled", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false }); const page = await context.newPage();
  try {
    for (const enctype of ["application/x-www-form-urlencoded", "multipart/form-data"]) {
      let request: { headers: Record<string, string>; body: string } | undefined;
      await page.route("https://api.feedbackrelay.app/v1/sdk/teams/browser-fixture/relays/contact", route => {
        request = { headers: route.request().headers(), body: route.request().postData()! };
        return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Accepted</title><p>Submission received</p>" });
      });
      await page.setContent(`<form action="https://api.feedbackrelay.app/v1/sdk/teams/browser-fixture/relays/contact" method="post" enctype="${enctype}"><input type="hidden" name="_relay_key" value="pk_browser_fixture"><input name="topic" value="one"><input name="topic" value="two"><button>Send</button></form>`);
      await page.getByRole("button", { name: "Send", exact: true }).click(); await expect(page.getByText("Submission received")).toBeVisible();
      expect(request!.headers["x-relay-key"]).toBeUndefined(); expect(request!.headers["content-type"]).toContain(enctype);
      expect(request!.body).toContain("pk_browser_fixture"); expect(request!.body).toContain("one"); expect(request!.body).toContain("two");
      await page.unrouteAll();
    }
  } finally { await context.close(); }
});
