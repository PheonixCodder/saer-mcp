import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { HOME_DIR, chromeExecutable } from "./platform.js";

export const SAER_BASE_URL = "https://agent.saer.pk";
export const SAER_LOGIN_URL = `${SAER_BASE_URL}/`;
export const SAER_UMRAH_URL = `${SAER_BASE_URL}/umrah-packages`;
export const SAER_TICKETS_URL = `${SAER_BASE_URL}/group-tickets`;

const SAER_HOST_RE = /^https:\/\/agent\.saer\.pk(\/|$)/i;

export const PROFILE_DIR = join(HOME_DIR, "chrome-profile");
export const CDP_PORT = Number(process.env.SAER_MCP_CDP_PORT ?? 9335);
export const CDP_URL = `http://127.0.0.1:${CDP_PORT}`;

let browser: Browser | null = null;
let pageLockTail: Promise<void> = Promise.resolve();

/**
 * Serializes Playwright Page operations in strict FIFO order (Spec 0001).
 * Prevents concurrent MCP tool calls from colliding on `page.goto()` inside the shared Chrome session.
 */
export async function withBrowserPageLock<T>(
  work: () => Promise<T>,
): Promise<T> {
  const prev = pageLockTail;
  let release!: () => void;
  pageLockTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await work();
  } finally {
    release();
  }
}

export async function isCdpUp(): Promise<boolean> {
  try {
    const res = await fetch(`${CDP_URL}/json/version`, {
      signal: AbortSignal.timeout(1_500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function launchDedicatedChrome(
  initialUrl: string = SAER_LOGIN_URL,
): Promise<void> {
  const chromePath = chromeExecutable();
  mkdirSync(PROFILE_DIR, { recursive: true });
  const child = spawn(
    chromePath,
    [
      `--user-data-dir=${PROFILE_DIR}`,
      `--remote-debugging-port=${CDP_PORT}`,
      "--no-first-run",
      "--no-default-browser-check",
      initialUrl,
    ],
    { detached: true, stdio: "ignore", windowsHide: false },
  );
  child.unref();

  for (let i = 0; i < 40; i++) {
    if (await isCdpUp()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(
    `Dedicated Chrome launched (${PROFILE_DIR}), but CDP port ${CDP_PORT} did not respond within 20s.`,
  );
}

async function ensureCdpHasPageTarget(initialUrl: string): Promise<void> {
  try {
    const res = await fetch(`${CDP_URL}/json/list`, {
      signal: AbortSignal.timeout(2_000),
    });
    if (!res.ok) return;
    const targets = (await res.json()) as { type?: string }[];
    const hasPage = Array.isArray(targets) && targets.some((t) => t.type === "page");
    if (!hasPage) {
      await fetch(`${CDP_URL}/json/new?${encodeURIComponent(initialUrl)}`, {
        method: "PUT",
        signal: AbortSignal.timeout(3_000),
      }).catch(() => undefined);
    }
  } catch {
    // Best-effort preflight
  }
}

export async function getBrowser(initialUrl?: string): Promise<Browser> {
  if (browser?.isConnected()) return browser;
  browser = null;
  if (!(await isCdpUp())) {
    await launchDedicatedChrome(initialUrl);
  }
  await ensureCdpHasPageTarget(initialUrl ?? SAER_UMRAH_URL);
  browser = await chromium.connectOverCDP(CDP_URL, { timeout: 12_000 });
  browser.on("disconnected", () => {
    browser = null;
  });
  return browser;
}

export async function getSaerPage(
  targetUrl: string = SAER_UMRAH_URL,
): Promise<Page> {
  let b = await getBrowser(targetUrl);
  let context = b.contexts()[0];
  if (!context) {
    browser = null;
    b = await getBrowser(targetUrl);
    context = b.contexts()[0];
  }
  if (!context) {
    throw new Error(
      "Dedicated Chrome has no default browser context; reopen with `npm run login`.",
    );
  }
  const existing = context
    .pages()
    .find((p) => !p.isClosed() && SAER_HOST_RE.test(p.url()));
  if (existing) return existing;

  const anyOpenTab = context.pages().find((p) => !p.isClosed());
  if (anyOpenTab && anyOpenTab.url() === "about:blank") {
    await anyOpenTab.goto(targetUrl, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    return anyOpenTab;
  }

  const page = await context.newPage();
  await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
  return page;
}
