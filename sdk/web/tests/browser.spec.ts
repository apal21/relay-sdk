import { expect, test } from "@playwright/test";
import { createServer } from "node:http";
import type {} from "./fixture";

let images: Buffer[];
let submissions: Record<string, unknown>[];
let parts: [string, string | { name: string; type: string; bytes: number[] }][];
let configuration: { schemaVersion: number; enabled: boolean; screenshotEnabled: boolean; uploadLimits?: { maxFiles: number; maxFileBytes: number; maxTotalFileBytes: number } };
let failUpload: boolean;
let settingsRequests: number;
let relayRequests: string[];
let serviceURL: string;
const service = createServer((request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type,X-Relay-Key");
  response.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  if (request.method === "OPTIONS") { response.writeHead(204).end(); return; }
  if (request.url !== "/object") expect(request.headers["x-relay-key"]).toBe("pk_browser_fixture");
  else expect(request.headers["x-relay-key"]).toBeUndefined();
  if (request.url !== "/object") relayRequests.push(`${request.method} ${request.url}`);
  if (request.method === "GET") { settingsRequests++; response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify(configuration)); return; }
  const chunks: Buffer[] = [];
  request.on("data", chunk => chunks.push(chunk));
  request.on("end", () => { void (async () => {
    const bytes = Buffer.concat(chunks);
    const contentType = request.headers["content-type"] ?? "";
    if (contentType.startsWith("multipart/form-data")) expect(contentType).toMatch(/^multipart\/form-data;\s*boundary=.+/i);
    if (request.url === "/object") {
      if (failUpload) { response.writeHead(503).end(); return; }
      const fields = await new Response(bytes, { headers: { "Content-Type": contentType } }).formData();
      const file = fields.get("file") as File; expect(file.type).toBe("image/png"); images.push(Buffer.from(await file.arrayBuffer()));
      response.writeHead(204).end(); return;
    }
    let body: Record<string, unknown>;
    if (contentType.startsWith("multipart/form-data")) {
      const form = await new Response(bytes, { headers: { "Content-Type": contentType } }).formData();
      body = JSON.parse(form.get("_relay_metadata") as string);
      for (const [name, value] of form) if (name !== "_relay_metadata") parts.push([name, typeof value === "string" ? value : { name: value.name, type: value.type, bytes: Array.from(new Uint8Array(await value.arrayBuffer())) }]);
    } else body = JSON.parse(bytes.toString());
    response.setHeader("Content-Type", "application/json");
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
  images = []; submissions = []; parts = []; settingsRequests = 0; relayRequests = []; failUpload = false;
  configuration = { schemaVersion: 2, enabled: true, screenshotEnabled: true, uploadLimits: { maxFiles: 10, maxFileBytes: 3 * 1024 * 1024, maxTotalFileBytes: 3 * 1024 * 1024 } };
  await page.goto(`/tests/fixture.html?baseUrl=${encodeURIComponent(serviceURL)}`); await page.waitForFunction(() => Boolean(window.fixture));
});

test("sends custom forms and multiple relays without UI or automatic event listeners", async ({ page }) => {
  configuration.screenshotEnabled = false;
  await page.evaluate(async () => {
    const values = new FormData(); values.append("topic", "one"); values.append("topic", "two"); values.append("count", "0");
    await window.fixture.client.send(values);
    const other = window.fixture.createClient("other");
    try { await other.send({ count: 0, active: false }); } finally { other.destroy(); }
  });
  expect(submissions[0]).not.toHaveProperty("data");
  expect(parts).toEqual([["topic", "one"], ["topic", "two"], ["count", "0"]]);
  expect(submissions[1]!.data).toEqual({ count: 0, active: false });
  expect(relayRequests).toEqual([
    "GET /v1/sdk/teams/browser-fixture/relays/contact", "POST /v1/sdk/teams/browser-fixture/relays/contact",
    "GET /v1/sdk/teams/browser-fixture/relays/other", "POST /v1/sdk/teams/browser-fixture/relays/other",
  ]);
  expect(submissions[0]).toMatchObject({ schemaVersion: 2, kind: "data", sdk: { name: "@feedbackrelay/web" }, app: { id: "com.example.browser-fixture" } });
  await page.keyboard.press("Control+Alt+h"); await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(images).toHaveLength(0);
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
  configuration.screenshotEnabled = false;
  await page.evaluate(async () => {
    const form = new FormData();
    for (const name of ['slash\\name', 'trailing\\', 'paired\\\\name', 'quoted"name']) form.append(name, "text");
    for (const name of ['part\\name.txt', 'trailing\\', 'paired\\\\name.txt', 'quoted"name.txt']) form.append("attachment", new File(["x"], name, { type: "text/plain" }));
    await window.fixture.client.send(form);
  });
  expect(parts).toEqual([
    ...['slash\\name', 'trailing\\', 'paired\\\\name', 'quoted"name'].map(name => [name, "text"]),
    ...['part\\name.txt', 'trailing\\', 'paired\\\\name.txt', 'quoted"name.txt'].map(name => ["attachment", { name, type: "text/plain", bytes: [120] }]),
  ]);
});

test("automatically normalizes unusual values but rejects oversized JSON before fetching settings", async ({ page }) => {
  configuration.screenshotEnabled = false;
  const rejected = await page.evaluate(async () => {
    const circular: Record<string, unknown> = { value: 42 }; circular.self = circular;
    await window.fixture.client.send(circular);
    await window.fixture.client.send({ secret: "Exact JSON" });
    try { await window.fixture.client.send("x".repeat(64 * 1024)); }
    catch (error) { return (error as { code: string }).code; }
  });
  expect(rejected).toBe("invalid-data"); expect(submissions).toHaveLength(2); expect(settingsRequests).toBe(2);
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
