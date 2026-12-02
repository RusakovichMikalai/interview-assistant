import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { _electron as electron, type ElectronApplication, type Page } from "playwright";

// Real-window smoke test. Launches `electron .` (the built app) and checks the
// window actually opens and paints the renderer. Needs a display, so it runs
// only under `npm run test:e2e`, never in the default sandboxed `npm test`.
// A throwaway user-data dir keeps the saved settings of the real app untouched.

const userData = mkdtempSync(join(tmpdir(), "ia-e2e-"));
// basic password store: safeStorage works under xvfb without a desktop keyring.
const launch = () =>
  electron.launch({ args: [".", `--user-data-dir=${userData}`, "--password-store=basic"], cwd: resolve(__dirname, "..") });
const KEY = "sk-e2e-secret-4242";
// Every profile/settings read the renderer can make; none may carry the key.
const rendererPayloads = (p: Page) =>
  p.evaluate(async () => JSON.stringify([await window.app!.invoke("profiles-list"), await window.app!.invoke("settings-get")]));

// Task 11.5c: a fake Ollama (OpenAI-compatible SSE) on the preset's port, started
// mid-test so the primary's connection check first fails, then passes.
// shortcut: a real ollama on 11434 breaks the "fails first" step; switch to an editable base URL when profiles get one.
let ollama: Server | undefined;
const startFakeOllama = () =>
  new Promise<void>((done, fail) => {
    ollama = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(JSON.stringify({ object: "list", data: [{ id: "fake-small" }, { id: "fake-big" }] }));
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      // A hint in bullet chunks (11.7); checks and the warm-up only need some text.
      const chunks = ["- Fake", " point one\n", "- point two"];
      res.end(chunks.map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join("") + "data: [DONE]\n\n");
    });
    ollama.once("error", fail).listen(11434, () => done()); // all interfaces: "localhost" may resolve to ::1
  });

let app: ElectronApplication;
let page: Page; // the Settings window
let hints: Page; // the Interview hint window

beforeAll(async () => {
  app = await launch();
  page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
});

afterAll(async () => {
  await app?.close();
  ollama?.close();
  rmSync(userData, { recursive: true, force: true });
});

const tab = (p: Page, id: string) => p.locator(`#tabs [data-tab="${id}"]`).click();

it("opens a window titled Interview Assistant", async () => {
  expect(await page.title()).toBe("Interview Assistant");
  expect(await app.evaluate(({ app }) => app.getPath("userData"))).toBe(userData);
});

it("runs the renderer script and paints the status line", async () => {
  // "Ready. v..." is set by renderer.js; the static HTML says "Skeleton build.",
  // so requiring "Ready" proves the module actually executed.
  await expect.poll(() => page.locator("#status").textContent()).toMatch(/^Ready\./);
});

// Task 11.10: launch opens Settings with the Interview tab first and no session hotkey.
it("opens in Settings with the Interview tab first", async () => {
  expect(await page.locator("#tabs button").allTextContents()).toEqual(["Interview", "LLM", "Audio", "General", "Hotkeys"]);
  expect(await page.locator('#tab-panels [data-tab="interview"] button.start').textContent()).toBe("Start interview");
  expect(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered("CommandOrControl+Shift+E"))).toBe(false);
});

// Task 6.1: the provider-profile CRUD UI must paint in the real window - the
// preset dropdown (ten choices since the subscription preset, 11.5c) and the "Add" control, now in the LLM tab.
it("paints the provider-profile add row with the preset choices", async () => {
  await tab(page, "llm");
  await expect.poll(() => page.locator("#profiles-add select.preset option").count()).toBe(10);
  expect(await page.locator("#profiles-add button.add").textContent()).toBe("Add");
});

// Task 11.5: a profile added in the LLM tab is saved in main; the key stays there.
it("adds a profile with a key that never reaches the renderer", async () => {
  await tab(page, "llm");
  await page.locator("#profiles-add select.preset").selectOption("deepseek");
  await page.locator("#profiles-add input.key").fill(KEY);
  await page.locator("#profiles-add button.add").click();
  // On failure the poll shows the tab's "Not saved: ..." status instead of a bare timeout.
  await expect
    .poll(async () => (await page.locator("#profiles-list .profile").count()) ? page.locator("#profiles-list .profile input.name").inputValue() : page.locator(".profiles-status").textContent())
    .toBe("DeepSeek");
  expect(await page.locator("#profiles-add input.key").inputValue()).toBe("");
  expect(await rendererPayloads(page)).not.toContain(KEY);
  expect(await page.content()).not.toContain(KEY);
  expect(readFileSync(join(userData, "settings.json"), "utf8")).not.toContain(KEY);
});

// Task 4.5: the pre-interview check paints a level meter per channel. Since 11.8 the
// levels are live (the host's real audio), so a warning may clear; any shown names its device.
it("paints the audio-check meters and silent-channel warnings", async () => {
  await tab(page, "audio");
  await expect.poll(() => page.locator("#precheck-meters .meter").count()).toBe(2);
  for (const w of await page.locator("#precheck-warnings .warning").allTextContents())
    expect(w).toMatch(/^(System audio is not captured on "default output"|Microphone is not capturing on "default microphone")$/);
});

it("saves a General setting through main", async () => {
  await tab(page, "general");
  await expect.poll(() => page.locator('select[name="language"]').inputValue()).toBe("ru");
  await page.locator('select[name="language"]').selectOption("en");
  await page.locator("button.save").click();
  await expect.poll(() => page.locator(".save-status").textContent()).toBe("Saved.");
});

it("screenshots the launched window", async () => {
  const shot = resolve(__dirname, "screenshots", "launch.png");
  mkdirSync(dirname(shot), { recursive: true });
  await page.screenshot({ path: shot });
});

// Task 11.5b: Start waits for a primary; the chain is the active profiles in list order.
const rows = (p: Page) => p.locator("#profiles-list .profile");
const rowNames = (p: Page) => rows(p).locator("input.name").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));

it("disables Start with the reason until an active primary is chosen", async () => {
  await tab(page, "interview");
  const start = page.locator('#tab-panels [data-tab="interview"] button.start');
  await expect.poll(() => start.isDisabled()).toBe(true);
  expect(await page.locator(".start-blocker").textContent()).toMatch(/primary/);

  await tab(page, "llm");
  await page.locator("#profiles-add select.preset").selectOption("ollama");
  await page.locator("#profiles-add button.add").click();
  await expect.poll(() => rows(page).count()).toBe(2);
  await rows(page).nth(1).locator("input.active").click(); // first active profile becomes primary
  await expect.poll(() => rows(page).nth(1).locator("input.primary").isChecked()).toBe(true);
  expect(await rows(page).nth(0).locator("input.primary").isDisabled()).toBe(true); // inactive cannot be primary
  await rows(page).nth(1).locator("button.up").click();
  await expect.poll(() => rowNames(page)).toEqual(["Ollama (local)", "DeepSeek"]);

  // Task 11.5c: nothing listens on 11434 yet, so the primary's check fails and blocks Start.
  const result = rows(page).nth(0).locator(".result");
  await expect.poll(() => result.getAttribute("data-state")).toBe("error");
  await tab(page, "interview");
  expect(await start.isDisabled()).toBe(true);
  await expect.poll(() => page.locator(".start-blocker").textContent()).toMatch(/Pick another primary model or fix the key/);

  // Test re-runs the check by hand; with the server up the row shows "checked".
  await startFakeOllama();
  await tab(page, "llm");
  await rows(page).nth(0).locator("button.test").click();
  await expect.poll(() => result.textContent()).toBe("\u2713 checked");
  // Task 11.5d: the provider's models become choices; the chosen model stays.
  const model = rows(page).nth(0).locator("select.model");
  await expect.poll(() => model.locator("option").allTextContents()).toEqual(["llama3.1", "fake-small", "fake-big", "Other\u2026"]);
  expect(await model.inputValue()).toBe("llama3.1");
  await tab(page, "interview");
  await expect.poll(() => start.isDisabled()).toBe(false);
  expect(await page.locator(".start-blocker").textContent()).toBe("");
});

// Task 11.10: Start interview opens the hint window, hides Settings and locks settings.
it("Start interview opens the hint window and locks settings", async () => {
  await tab(page, "interview");
  const opened = app.waitForEvent("window");
  await page.locator("button.start").click();
  hints = await opened;
  await hints.waitForLoadState("domcontentloaded");
  expect(hints.url()).toContain("view=interview");
  expect(await hints.locator("#tabs button").count()).toBe(0);
  // Only the hint window is visible: Settings is hidden for the whole interview.
  await expect.poll(() => app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().filter((w) => w.isVisible()).map((w) => w.webContents.getURL().includes("view=interview")))).toEqual([true]);
  expect(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered("CommandOrControl+Shift+E"))).toBe(true);
  await expect(hints.evaluate(() => window.app!.invoke("settings-save", { language: "ru" }))).rejects.toThrow(/locked during an interview/);
});

// Runs on Linux (xvfb), where content protection is unavailable, so the window
// must say so rather than claim it is hidden (task 8.1).
it("shows that hiding from capture is unsupported on Linux", async () => {
  await expect.poll(() => hints.locator("#protection").textContent()).toMatch(/not supported/);
  expect(await hints.locator("#protection").getAttribute("data-disabled")).toBe("true");
});

// Task 11.4: the hide toggle goes renderer -> preload -> main, main applies it
// (the low-visibility flags pin the window on top) and the badge repaints from
// main's "protection" event. Linux disables the button, so the bridge is called directly.
// Off the band the overlay starts hidden (on top); the toggle flips that.
it("hide toggle reaches main and the badge shows the applied state", async () => {
  const onTop = () => app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("view=interview"))!.isAlwaysOnTop());
  expect(await onTop()).toBe(true);
  await hints.evaluate(() => (document.getElementById("protection")!.textContent = "stale"));
  const state = await hints.evaluate(() => window.app!.invoke("toggle-hide"));
  expect(state.label).toMatch(/not supported/);
  await expect.poll(() => hints.locator("#protection").textContent()).toBe(state.label);
  expect(await onTop()).toBe(false);
  await hints.evaluate(() => window.app!.invoke("toggle-hide"));
  expect(await onTop()).toBe(true);
  await expect(hints.evaluate(() => (window.app as any).invoke("nope"))).rejects.toThrow(/not allowed/);
});

// Task 8.4: the capture self-check must report the window VISIBLE when protection
// is off (Linux is always off). Paint the marker across the window, grab the real
// screen through desktopCapturer in the main process, and confirm it leaked in.
it("capture self-check sees the window when protection is off", async () => {
  await hints.evaluate(() => {
    const el = document.createElement("div");
    el.id = "capture-marker";
    el.style.cssText = "position:fixed;inset:0;z-index:99999;background:rgb(255,0,170)";
    document.body.appendChild(el);
  });
  await hints.waitForTimeout(400); // let the compositor present the marker before the grab

  // app.evaluate runs in the main process with `electron` injected but no `require`,
  // so this mirrors capture-probe.ts / self-check.ts (CAPTURE_MARKER rgb(255,0,170),
  // BGRA->RGBA, tolerance 16, floor 0.005) rather than importing them. Those pure
  // parts are covered directly by test/self-check.test.ts.
  const result = await app.evaluate(async ({ desktopCapturer, screen }) => {
    const { width, height } = screen.getPrimaryDisplay().size;
    const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width, height } });
    if (sources.length === 0) return { visible: false, sources: 0, size: { width: 0, height: 0 }, fraction: 0 };
    const img = sources[0].thumbnail;
    const size = img.getSize();
    const bgra = img.toBitmap();
    const n = size.width * size.height;
    let hit = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const b = bgra[o];
      const g = bgra[o + 1];
      const r = bgra[o + 2];
      if (Math.abs(r - 255) <= 16 && Math.abs(g - 0) <= 16 && Math.abs(b - 170) <= 16) hit++;
    }
    const fraction = n ? hit / n : 0;
    return { visible: fraction >= 0.005, sources: sources.length, size, fraction };
  });

  expect(result.visible, JSON.stringify(result)).toBe(true);
});

// Task 11.7: a question typed in the dev input becomes an interviewer turn, and
// its hint streams from the fake model into the overlay as bullets.
it("a typed question streams a hint into the overlay", async () => {
  await hints.evaluate(() => document.getElementById("capture-marker")?.remove());
  const input = hints.locator("#dev-question input");
  await input.fill("What is a closure?");
  await input.press("Enter");
  await expect.poll(() => hints.locator("#hint-feed li").allTextContents(), { timeout: 15_000 }).toEqual(["Fake point one", "point two"]);
  expect(await hints.locator("#transcript .turn .text").allTextContents()).toEqual(["What is a closure?"]);
});

// Task 11.10: stop returns to Settings: the hint window closes, hotkeys go, settings unlock.
it("stop interview returns to Settings", async () => {
  const closed = hints.waitForEvent("close");
  void hints.evaluate(() => window.app!.invoke("stop-interview")).catch(() => {});
  await closed;
  await expect.poll(() => app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((w) => [w.isVisible(), w.webContents.getURL().includes("view=interview")]))).toEqual([[true, false]]);
  expect(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered("CommandOrControl+Shift+E"))).toBe(false);
});

// App-shell spec "Saved choice survives restart".
it("shows the saved General setting after a restart", async () => {
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await tab(page, "general");
  await expect.poll(() => page.locator('select[name="language"]').inputValue()).toBe("en");
});

it("shows the saved profiles after a restart in order, with active and primary, still without keys", async () => {
  await tab(page, "llm");
  await expect.poll(() => rowNames(page)).toEqual(["Ollama (local)", "DeepSeek"]);
  expect(await rows(page).nth(0).locator("input.primary").isChecked()).toBe(true);
  expect(await rows(page).nth(1).locator("input.active").isChecked()).toBe(false);
  expect(await rows(page).nth(1).locator("input.model").inputValue()).toBe("deepseek-chat");
  // Checks live in memory: the restarted app checks the active primary again on its own.
  await expect.poll(() => rows(page).nth(0).locator(".result").textContent()).toBe("\u2713 checked");
  expect(await rows(page).nth(1).locator(".result").textContent()).toBe("");
  expect(await rendererPayloads(page)).not.toContain(KEY);
});
