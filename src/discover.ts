import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, Response } from "playwright-core";
import {
  SAER_TICKETS_URL,
  SAER_UMRAH_URL,
  getSaerPage,
  withBrowserPageLock,
} from "./chrome.js";
import { logger, redactSecrets } from "./logger.js";
import { formatPktTimestamp } from "./platform.js";
import { SAER_SELECTORS } from "./site/selectors.js";
import { inspectSessionOnPage, waitForSessionVerification } from "./site/session.js";

const RAW_DIR = join(process.cwd(), "tests", "fixtures", "saer", "raw");

interface CapturedApiCall {
  stage: string;
  method: string;
  url: string;
  status: number;
  contentType: string;
  byteLength: number;
  topLevelKeys: string[] | null;
  arrayLength: number | null;
  sampleFile: string | null;
}

function scrubPayload(raw: string): string {
  return redactSecrets(raw)
    .replace(/\b03\d{2}[-\s]?\d{7}\b/g, "[REDACTED_PHONE]")
    .replace(/\b\+92\s?3\d{2}[-\s]?\d{7}\b/g, "[REDACTED_PHONE]")
    .replace(/\b\d{5}-\d{7}-\d\b/g, "[REDACTED_CNIC]")
    .replace(/\bPK\d{2}[A-Z]{4}\d{16}\b/g, "[REDACTED_IBAN]");
}

async function capturePageStructure(page: Page) {
  return page.evaluate(() => {
    const pickText = (sel: string, limit = 30) =>
      [...document.querySelectorAll(sel)]
        .map((el) => (el as HTMLElement).innerText?.trim())
        .filter((t): t is string => Boolean(t))
        .slice(0, limit);

    const inputs = [...document.querySelectorAll("input, select")]
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute("type"),
        name: el.getAttribute("name"),
        id: el.getAttribute("id"),
        placeholder: el.getAttribute("placeholder"),
        ariaLabel: el.getAttribute("aria-label"),
      }))
      .slice(0, 50);

    const links = [...document.querySelectorAll("a[href]")]
      .map((a) => ({
        href: a.getAttribute("href"),
        text: (a as HTMLElement).innerText?.trim().slice(0, 60),
      }))
      .slice(0, 40);

    return {
      url: location.href,
      title: document.title,
      headings: pickText("h1, h2, h3", 25),
      buttons: pickText("button, [role='tab']", 40),
      tableHeaders: pickText("th", 25),
      inputs,
      links,
      bodyTextPreview: (document.body?.innerText ?? "").slice(0, 4000),
    };
  });
}

async function main(): Promise<void> {
  mkdirSync(RAW_DIR, { recursive: true });

  await withBrowserPageLock(async () => {
    const page = await getSaerPage(SAER_UMRAH_URL);
    const capturedCalls: CapturedApiCall[] = [];
    let currentStage = "init";
    let sampleIdx = 0;

    const onResponse = async (res: Response) => {
      try {
        const url = res.url();
        const contentType = res.headers()["content-type"] ?? "";
        if (!contentType.includes("json")) return;
        if (!/saer\.pk/i.test(url)) return;

        const body = await res.text().catch(() => "");
        if (!body) return;
        const scrubbed = scrubPayload(body);

        let topLevelKeys: string[] | null = null;
        let arrayLength: number | null = null;
        try {
          const parsed: unknown = JSON.parse(scrubbed);
          if (Array.isArray(parsed)) {
            arrayLength = parsed.length;
          } else if (parsed && typeof parsed === "object") {
            topLevelKeys = Object.keys(parsed as Record<string, unknown>).slice(0, 25);
          }
        } catch {
          // Non-JSON body
        }

        sampleIdx++;
        const sampleFile = `xhr-${String(sampleIdx).padStart(3, "0")}-${currentStage}.json`;
        writeFileSync(join(RAW_DIR, sampleFile), scrubbed, "utf8");

        capturedCalls.push({
          stage: currentStage,
          method: res.request().method(),
          url: scrubPayload(url),
          status: res.status(),
          contentType,
          byteLength: scrubbed.length,
          topLevelKeys,
          arrayLength,
          sampleFile,
        });
      } catch {
        // Ignore transient response read failures
      }
    };

    page.on("response", onResponse);

    try {
      currentStage = "umrah-all-flights";
      await page.goto(SAER_UMRAH_URL, {
        waitUntil: "networkidle",
        timeout: 45_000,
      }).catch(() => undefined);
      await waitForSessionVerification(page, 12_000);
      await page.waitForTimeout(1_500);

      const session = await inspectSessionOnPage(page);
      if (!session.signedIn) {
        logger.warn("Not signed into agent.saer.pk; aborting discovery", {
          currentUrl: session.currentUrl,
        });
        process.stderr.write(
          `\nNot signed in (currently on ${session.currentUrl}). Run \`npm run login\`, complete 2FA, and re-run \`npm run discover\`.\n`,
        );
        process.exitCode = 2;
        return;
      }

      const umrahAllFlights = await capturePageStructure(page);
      writeFileSync(
        join(RAW_DIR, "umrah-all-flights.html"),
        scrubPayload(await page.content()),
        "utf8",
      );

      // Read-only tab switches on /umrah-packages (never clicking Book/Order)
      let umrahWithFlight: Awaited<ReturnType<typeof capturePageStructure>> | null = null;
      const withFlightTab = page.locator(SAER_SELECTORS.umrahTabs.withFlight).first();
      if ((await withFlightTab.count()) > 0) {
        currentStage = "umrah-with-flight";
        await withFlightTab.click();
        await page.waitForTimeout(1_200);
        umrahWithFlight = await capturePageStructure(page);
      }

      let umrahWithoutFlight: Awaited<ReturnType<typeof capturePageStructure>> | null = null;
      const withoutFlightTab = page.locator(SAER_SELECTORS.umrahTabs.withoutFlight).first();
      if ((await withoutFlightTab.count()) > 0) {
        currentStage = "umrah-without-flight";
        await withoutFlightTab.click();
        await page.waitForTimeout(1_200);
        umrahWithoutFlight = await capturePageStructure(page);
        writeFileSync(
          join(RAW_DIR, "umrah-without-flight.html"),
          scrubPayload(await page.content()),
          "utf8",
        );
      }

      currentStage = "group-tickets";
      await page.goto(SAER_TICKETS_URL, {
        waitUntil: "networkidle",
        timeout: 45_000,
      }).catch(() => undefined);
      await waitForSessionVerification(page, 12_000);
      await page.waitForTimeout(1_500);

      const groupTickets = await capturePageStructure(page);
      writeFileSync(
        join(RAW_DIR, "group-tickets.html"),
        scrubPayload(await page.content()),
        "utf8",
      );

      const summary = {
        capturedAtPkt: formatPktTimestamp(),
        session,
        capturedApiCount: capturedCalls.length,
        capturedApiCalls: capturedCalls,
        pages: {
          umrahAllFlights,
          umrahWithFlight,
          umrahWithoutFlight,
          groupTickets,
        },
      };

      const summaryPath = join(RAW_DIR, "discovery-summary.json");
      writeFileSync(
        summaryPath,
        scrubPayload(JSON.stringify(summary, null, 2)),
        "utf8",
      );

      logger.info("SAER.PK empirical discovery complete", {
        summaryPath,
        apiCalls: capturedCalls.length,
      });
      process.stderr.write(
        `\nDiscovery complete! Captured ${capturedCalls.length} JSON API calls and scrubbed DOM snapshots in:\n${RAW_DIR}\n`,
      );
    } finally {
      page.off("response", onResponse);
    }
  });
  process.exit(0);
}

main().catch((err: unknown) => {
  logger.error("Discovery script failed", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
