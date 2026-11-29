import { expect, test } from "@playwright/test";
import { createServer } from "node:http";
import type {} from "./fixture";

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/fixture.html");
  await page.waitForFunction(() => Boolean(window.fixture));
});

test("snapshots real browser diagnostics and continues when an optional getter is unavailable", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  const opening = await page.evaluate(() => {
    document.documentElement.dir = "rtl";
    return {
      hardwareConcurrency: navigator.hardwareConcurrency, maxTouchPoints: navigator.maxTouchPoints,
      screenWidth: screen.width, screenHeight: screen.height,
      screenAvailableWidth: screen.availWidth, screenAvailableHeight: screen.availHeight, colorDepth: screen.colorDepth,
      secureContext: isSecureContext, crossOriginIsolated,
      visualViewport: visualViewport ? { width: visualViewport.width, height: visualViewport.height, scale: visualViewport.scale, offsetLeft: visualViewport.offsetLeft, offsetTop: visualViewport.offsetTop } : undefined,
    };
  });
  await page.evaluate(() => window.fixture.open(false));
  await page.getByRole("textbox", { name: "Feedback", exact: true }).fill("Opening diagnostics");
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  const device = await page.evaluate(() => window.fixture.reports[0]!.device);
  expect(device).toMatchObject({ ...opening, appearance: "dark", reducedMotion: true, layoutDirection: "rtl" });
  await page.evaluate(() => {
    Object.defineProperty(navigator, "hardwareConcurrency", { configurable: true, get() { throw new Error("Unavailable"); } });
    return window.fixture.open(false);
  });
  await page.getByRole("textbox", { name: "Feedback", exact: true }).fill("Optional failure");
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  const fallback = await page.evaluate(() => window.fixture.reports[1]!.device);
  expect(fallback).not.toHaveProperty("hardwareConcurrency");
  expect(fallback).toMatchObject({ appearance: "dark", reducedMotion: true, layoutDirection: "rtl", screenWidth: opening.screenWidth });
});

test("built-in delivery uploads a binary PNG and waits for the final event receipt", async ({ page }) => {
  let uploaded: Buffer | undefined;
  let storageKey: string | string[] | undefined;
  let uploadRequest: { reportId: string; screenshot: { byteSize: number } } | undefined;
  let event: Record<string, unknown> | undefined;
  let accept!: () => void;
  const accepted = new Promise<void>(resolve => { accept = resolve; });
  let baseUrl = "";
  const server = createServer((request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type,X-Feedback-Key");
    response.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    if (request.method === "OPTIONS") { response.writeHead(204).end(); return; }
    if (request.method === "GET") {
      expect(request.method).toBe("GET");
      expect(request.headers["x-feedback-key"]).toBe("pk_browser_test");
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ schemaVersion: 1, type: "form", enabled: true, screenshotEnabled: true, shakeEnabled: false, shortcut: null }));
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(chunk));
    request.on("end", () => {
      const bytes = Buffer.concat(chunks);
      if (request.url === "/objects") {
        uploaded = bytes; storageKey = request.headers["x-feedback-key"];
        response.writeHead(204).end();
      } else {
        response.setHeader("Content-Type", "application/json");
        const body = JSON.parse(bytes.toString());
        if (request.url?.endsWith("/uploads")) {
          uploadRequest = body;
          response.end(JSON.stringify({ uploadId: "upload-browser", url: `${baseUrl}/objects`, fields: { key: "capture.png", policy: "signed" }, expiresAt: "2026-11-28T00:10:00Z" }));
        } else {
          event = body;
          void accepted.then(() => response.end(JSON.stringify({ receipt: { eventId: "event-browser", reportId: body.id, receivedAt: "2026-11-28T00:01:00Z" } })));
        }
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server has no TCP address.");
  baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await page.evaluate(async baseUrl => {
      window.fixture.client.destroy();
      const source = "/src/index.ts";
      const { createFeedback } = await import(source);
      window.fixture.client = createFeedback({ appId: "example.browser", delivery: { baseUrl, projectId: "project", triggerId: "form", publishableKey: "pk_browser_test" } });
      await window.fixture.client.open();
    }, baseUrl);
    const dialog = page.getByRole("dialog", { name: "Feedback", exact: true });
    await dialog.getByRole("textbox", { name: "Feedback", exact: true }).fill("Deliver this PNG");
    await dialog.getByRole("button", { name: "Submit", exact: true }).click();
    await expect.poll(() => Boolean(event)).toBe(true);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Submit", exact: true })).toBeDisabled();
    expect(storageKey).toBeUndefined();
    expect(uploaded?.includes(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
    expect(uploadRequest?.screenshot.byteSize).toBeGreaterThan(0);
    expect(event).toMatchObject({ id: uploadRequest?.reportId, message: "Deliver this PNG", uploadId: "upload-browser", screenshot: { mimeType: "image/png", byteSize: uploadRequest?.screenshot.byteSize } });
    expect(Object.keys(event!.screenshot as object).sort()).toEqual(["byteSize", "height", "mimeType", "width"]);
    accept();
    await expect(dialog).toHaveCount(0);
  } finally {
    accept();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("event triggers send normalized errors to the configuration URL without opening UI", async ({ page }) => {
  const requests: string[] = [];
  let event: Record<string, unknown> | undefined;
  const server = createServer((request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type,X-Feedback-Key");
    response.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    if (request.method === "OPTIONS") { response.writeHead(204).end(); return; }
    requests.push(`${request.method} ${request.url}`);
    expect(request.headers["x-feedback-key"]).toBe("pk_event_test");
    response.setHeader("Content-Type", "application/json");
    if (request.method === "GET") {
      response.end(JSON.stringify({ schemaVersion: 1, type: "event", enabled: true, screenshotEnabled: false, shakeEnabled: true, shortcut: { key: "h", ctrl: true, alt: true } }));
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(chunk));
    request.on("end", () => {
      event = JSON.parse(Buffer.concat(chunks).toString());
      response.end(JSON.stringify({ receipt: { eventId: "accepted-event", reportId: event!.id, receivedAt: "2026-11-29T00:00:00Z" } }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server has no TCP address.");
  try {
    const result = await page.evaluate(async baseUrl => {
      window.fixture.client.destroy();
      const source = "/src/index.ts";
      const { createFeedback } = await import(source);
      const client = createFeedback({ appId: "example.event", delivery: { baseUrl, projectId: "project", triggerId: "errors", publishableKey: "pk_event_test" } });
      window.fixture.client = client;
      const error = new Error("Checkout failed", { cause: new Error("Offline") });
      const details = { error, password: "never-send", self: null as unknown };
      details.self = details;
      return client.invoke(details);
    }, `http://127.0.0.1:${address.port}`);
    expect(requests).toEqual(["GET /v1/sdk/projects/project/triggers/errors", "POST /v1/sdk/projects/project/triggers/errors"]);
    expect(result).toEqual({ status: "submitted", reportId: event!.id });
    expect(event).toMatchObject({ type: "event", message: "", data: { type: "object", truncated: false, value: { error: { message: "Checkout failed", cause: { message: "Offline" } }, password: { $type: "redacted" }, self: { $ref: "#" } } } });
    expect(event).not.toHaveProperty("screenshot");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.keyboard.press("Control+Alt+h");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("captures viewport before the form, hides private/password regions, and preserves the live page", async ({ page }) => {
  await page.getByRole("button", { name: "Open feedback", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Feedback", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("img")).toBeVisible();
  await dialog.getByRole("textbox", { name: "Feedback", exact: true }).fill("  A real captured report  ");
  await dialog.getByRole("button", { name: "Submit", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const captured = await page.evaluate(async () => {
    const report = window.fixture.reports[0]!;
    const screenshot = report.screenshot!;
    const image = await createImageBitmap(screenshot.blob);
    const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext("2d")!; context.drawImage(image, 0, 0); image.close();
    const pixel = (x: number, y: number) => Array.from(context.getImageData(x, y, 1, 1).data).slice(0, 3);
    return {
      mimeType: screenshot.mimeType, type: screenshot.blob.type,
      width: screenshot.width, height: screenshot.height, imageWidth: canvas.width, imageHeight: canvas.height,
      viewport: { width: innerWidth, height: innerHeight },
      publicPixel: pixel(40, 30), privatePixel: pixel(40, 90), passwordPixel: pixel(40, 150),
      centerPixel: pixel(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2)),
      privateLiveColor: getComputedStyle(document.querySelector("#private")!).backgroundColor,
      passwordLiveValue: document.querySelector<HTMLInputElement>("#password")!.value,
      message: report.message, deviceKeys: Object.keys(report.device),
    };
  });
  expect(captured.mimeType).toBe("image/png"); expect(captured.type).toBe("image/png");
  expect(captured.imageWidth).toBe(captured.width); expect(captured.imageHeight).toBe(captured.height);
  expect(captured.width).toBe(captured.viewport.width); expect(captured.height).toBe(captured.viewport.height);
  expect(captured.publicPixel).toEqual([0, 180, 0]);
  expect(captured.privatePixel).not.toEqual([240, 0, 0]); expect(captured.passwordPixel).not.toEqual([240, 0, 0]);
  expect(captured.centerPixel).toEqual([240, 240, 240]);
  expect(captured.privateLiveColor).toBe("rgb(240, 0, 0)"); expect(captured.passwordLiveValue).toBe("never-send-password");
  expect(captured.message).toBe("A real captured report");
  expect(captured.deviceKeys.every(key => ["viewport", "language", "userAgent", "online", "hardwareConcurrency", "deviceMemoryGiB", "maxTouchPoints", "screenWidth", "screenHeight", "screenAvailableWidth", "screenAvailableHeight", "colorDepth", "appearance", "reducedMotion", "contrast", "forcedColors", "pointer", "hover", "layoutDirection", "visualViewport", "secureContext", "crossOriginIsolated", "networkEffectiveType", "networkRttMs", "networkDownlinkMbps", "networkSaveData"].includes(key))).toBe(true);
});

test("captures the current scroll position and fixed content, without a full-page image", async ({ page }) => {
  await page.evaluate(() => scrollTo(0, 950));
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(950);
  await page.evaluate(() => window.fixture.open());
  await page.getByRole("textbox", { name: "Feedback", exact: true }).fill("Scrolled capture");
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  const captured = await page.evaluate(async () => {
    const shot = window.fixture.reports[0]!.screenshot!;
    const bitmap = await createImageBitmap(shot.blob);
    const canvas = document.createElement("canvas"); canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext("2d")!; context.drawImage(bitmap, 0, 0); bitmap.close();
    const pixel = (x: number, y: number) => Array.from(context.getImageData(x, y, 1, 1).data).slice(0, 3);
    return { width: shot.width, height: shot.height, viewportWidth: innerWidth, viewportHeight: innerHeight,
      scroll: scrollY, publicPixel: pixel(40, 60), fixedPixel: pixel(220, 30) };
  });
  expect(captured.width).toBe(captured.viewportWidth); expect(captured.height).toBe(captured.viewportHeight);
  expect(captured.scroll).toBe(950);
  expect(captured.publicPixel).toEqual([0, 180, 0]); expect(captured.fixedPixel).toEqual([0, 0, 180]);
});

test("omits private custom elements and iframe documents without changing the live page", async ({ page }) => {
  await page.evaluate(async () => {
    customElements.define("fixture-secret", class extends HTMLElement {
      constructor() {
        super(); this.attachShadow({ mode: "open" }).innerHTML = '<div style="height:40px;background:rgb(240,0,0)">Private</div>';
      }
    });
    for (const [top, attribute] of [[220, "data-feedback-private"], [280, "class"]] as const) {
      const secret = document.createElement("fixture-secret");
      secret.setAttribute(attribute, attribute === "class" ? "fixture-private" : "");
      secret.style.cssText = `position:absolute;display:block;left:20px;top:${top}px;width:120px;height:40px`;
      document.body.append(secret);
    }
    const frame = document.createElement("iframe");
    frame.style.cssText = "position:absolute;left:20px;top:340px;width:120px;height:40px;border:0";
    const loaded = new Promise<void>((resolve) => { frame.onload = () => resolve(); });
    frame.srcdoc = '<style>html,body{margin:0}</style><div data-feedback-private style="height:40px;background:rgb(240,0,0)">Private frame</div>';
    document.body.append(frame); await loaded;
    for (const [top, isPrivate] of [[400, true], [460, false]] as const) {
      const host = document.createElement("div");
      host.style.cssText = `position:absolute;left:20px;top:${top}px;width:120px;height:40px;background:${isPrivate ? "rgb(240,0,0)" : "rgb(0,180,0)"}`;
      host.attachShadow({ mode: "open" }).innerHTML = isPrivate ? '<slot data-feedback-private></slot>' : '<slot></slot>';
      host.append("Assigned text"); document.body.append(host);
    }
    await window.fixture.open();
  });
  await page.getByRole("textbox", { name: "Feedback", exact: true }).fill("Private regions excluded");
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  const result = await page.evaluate(async () => {
    const image = await createImageBitmap(window.fixture.reports[0]!.screenshot!.blob);
    const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext("2d")!; context.drawImage(image, 0, 0); image.close();
    return {
      pixels: [230, 290, 350, 410, 490].map((y) => Array.from(context.getImageData(40, y, 1, 1).data).slice(0, 3)),
      liveSecrets: document.querySelectorAll("fixture-secret").length,
      liveFrame: document.querySelector("iframe")!.contentDocument!.querySelector("[data-feedback-private]")!.textContent,
    };
  });
  expect(result.pixels).toEqual([[240, 240, 240], [240, 240, 240], [240, 240, 240], [240, 240, 240], [0, 180, 0]]);
  expect(result.liveSecrets).toBe(2); expect(result.liveFrame).toBe("Private frame");
});

test("empty pages finish capture without leaving polling intervals", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const intervals = new Set<number>();
    const start = window.setInterval; const stop = window.clearInterval;
    window.setInterval = ((...args: Parameters<typeof setInterval>) => {
      const id = start(...args); intervals.add(id); return id;
    }) as typeof setInterval;
    window.clearInterval = (id) => { if (id !== undefined) intervals.delete(id); stop(id); };
    document.body.replaceChildren();
    try {
      await window.fixture.open();
      const screenshotAvailable = Boolean(document.querySelector("[data-feedback-sdk]")?.shadowRoot?.querySelector("img"));
      window.fixture.client.close();
      return { intervals: intervals.size, screenshotAvailable };
    } finally { window.setInterval = start; window.clearInterval = stop; }
  });
  expect(result).toEqual({ intervals: 0, screenshotAvailable: true });
});

test("supports removing an image and retrying an async failure with the same report identity", async ({ page }) => {
  await page.evaluate(() => { window.fixture.mode = "failure"; });
  await page.evaluate(() => window.fixture.open());
  await page.getByRole("button", { name: "Remove screenshot", exact: true }).click();
  await page.getByRole("textbox", { name: "Feedback", exact: true }).fill("Retry me");
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Feedback", exact: true })).toHaveValue("Retry me");
  await expect(page.getByRole("button", { name: "Submit", exact: true })).toBeEnabled();
  await page.evaluate(() => { window.fixture.mode = "success"; });
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Feedback", exact: true })).toHaveCount(0);
  const reports = await page.evaluate(() => window.fixture.reports.map(({ id, screenshot }) => ({ id, hasScreenshot: Boolean(screenshot) })));
  expect(reports).toHaveLength(2); expect(reports[0]!.id).toBe(reports[1]!.id);
  expect(reports.every(report => !report.hasScreenshot)).toBe(true);
});

test("Close remains available during pending host delivery, signals cancel, and restores focus", async ({ page }) => {
  await page.evaluate(() => { window.fixture.mode = "pending"; });
  await page.getByRole("button", { name: "Open feedback", exact: true }).focus();
  await page.evaluate(() => window.fixture.open(false));
  await page.getByRole("textbox", { name: "Feedback", exact: true }).fill("Pending report");
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  await expect(page.getByRole("button", { name: "Submit", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Feedback", exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.fixture.cancellations)).toBe(1);
  await expect(page.getByRole("button", { name: "Open feedback", exact: true })).toBeFocused();
});

test("an invocation signal closes a presented form and cancels its pending handler", async ({ page }) => {
  await page.evaluate(async () => {
    window.fixture.mode = "pending";
    const controller = new AbortController();
    window.addEventListener("cancel-feedback-test", () => controller.abort(), { once: true });
    await window.fixture.client.invoke({ source: "signal" }, { screenshot: false, signal: controller.signal });
  });
  await page.getByRole("textbox", { name: "Feedback", exact: true }).fill("Cancel this form");
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  await expect(page.getByRole("button", { name: "Submit", exact: true })).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event("cancel-feedback-test")));
  await expect(page.getByRole("dialog", { name: "Feedback", exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.fixture.cancellations)).toBe(1);
  await page.evaluate(() => window.fixture.open(false));
  await expect(page.getByRole("dialog", { name: "Feedback", exact: true })).toBeVisible();
});

test("keyboard opening is opt-in, skips editable fields, and Escape dismisses the single dialog", async ({ page }) => {
  await page.evaluate(() => window.fixture.client.setScreenshotEnabled(false));
  await page.keyboard.press("Control+Alt+h");
  await expect(page.getByRole("dialog", { name: "Feedback", exact: true })).toHaveCount(0);
  await page.evaluate(() => window.fixture.client.setShortcut({ key: "h", ctrl: true, alt: true }));
  await page.locator("#password").focus();
  await page.keyboard.press("Control+Alt+h");
  await expect(page.getByRole("dialog", { name: "Feedback", exact: true })).toHaveCount(0);
  await page.locator("body").click({ position: { x: 500, y: 400 } });
  await page.keyboard.press("Control+Alt+h");
  await expect(page.getByRole("dialog", { name: "Feedback", exact: true })).toBeVisible();
  await page.keyboard.press("Control+Alt+h");
  await expect(page.getByRole("dialog", { name: "Feedback", exact: true })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Feedback", exact: true })).toHaveCount(0);
});
