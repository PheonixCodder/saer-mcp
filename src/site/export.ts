import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { getSaerPage, SAER_UMRAH_URL, withBrowserPageLock } from "../chrome.js";
import { logger } from "../logger.js";
import { OUTPUT_ROOT, formatPktTimestamp } from "../platform.js";
import {
  assertSaerCircuitClosed,
  markSaerRequestCompleted,
  waitForSaerPacingSlot,
} from "./pacing.js";
import { inspectSessionOnPage } from "./session.js";

export interface PackageExportInput {
  marginValue: number;
  marginType: "pkr" | "percent";
  format: "pdf" | "image";
  hotelNames?: string[];
}

export interface PackageExportResult {
  exportedAtPkt: string;
  format: "pdf" | "image";
  marginValue: number;
  marginType: "pkr" | "percent";
  selectedRowsTicked: number;
  savedPath: string;
  note: string;
}

/**
 * Automates SAER.PK's non-destructive `Export` ("Send to your customer") modal (Spec 0005 & 0007).
 * Optionally ticks specific hotel row checkboxes before opening Export.
 * Strictly read-only — never clicks Book, Place order, or Send to desk (CONST-SEC-01).
 */
export async function exportSaerCustomerSheet(
  input: PackageExportInput,
): Promise<PackageExportResult> {
  assertSaerCircuitClosed();
  mkdirSync(OUTPUT_ROOT, { recursive: true });

  return withBrowserPageLock(async () => {
    assertSaerCircuitClosed();
    const page = await getSaerPage(SAER_UMRAH_URL);
    const session = await inspectSessionOnPage(page, { fetchApiMeta: false });
    assertSaerCircuitClosed();
    if (!session.signedIn) {
      throw new Error(
        "SAER.PK session is not active. Run `npm run login` and complete 2FA sign-in first.",
      );
    }

    if (!/\/umrah-packages/i.test(page.url())) {
      await waitForSaerPacingSlot("standard");
      try {
        await page.goto(SAER_UMRAH_URL, {
          waitUntil: "networkidle",
          timeout: 30_000,
        });
      } finally {
        markSaerRequestCompleted();
      }
    }

    // Optional selective hotel row ticking ("tick packages to export them")
    let selectedRowsTicked = 0;
    if (input.hotelNames && input.hotelNames.length > 0) {
      for (const hotelName of input.hotelNames) {
        const row = page
          .locator("tr, [role='row']")
          .filter({ hasText: new RegExp(hotelName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") })
          .first();
        const checkbox = row.locator('input[type="checkbox"]').first();
        if ((await checkbox.count()) > 0 && !(await checkbox.isChecked())) {
          await checkbox.check().catch(() => undefined);
          selectedRowsTicked++;
        }
      }
    }

    const exportTrigger = page
      .locator("button")
      .filter({ hasText: /^Export$/i })
      .first();
    if ((await exportTrigger.count()) === 0) {
      throw new Error(
        "No visible `Export` button found on the current SAER.PK Umrah Packages screen.",
      );
    }

    await exportTrigger.click();
    await page.waitForTimeout(800);

    const marginModeBtn = page
      .locator("button")
      .filter({ hasText: input.marginType === "percent" ? /^%$/ : /^PKR$/i })
      .first();
    if ((await marginModeBtn.count()) > 0) {
      await marginModeBtn.click();
    }

    if (input.marginValue > 0) {
      const marginInput = page.locator('input[type="number"], input[inputmode="numeric"]').first();
      if ((await marginInput.count()) > 0) {
        await marginInput.fill(String(Math.round(input.marginValue)));
      }
    }

    const formatBtn = page
      .locator("button")
      .filter({ hasText: input.format === "image" ? /^Image$/i : /^PDF$/i })
      .first();
    if ((await formatBtn.count()) === 0) {
      throw new Error(
        `Could not locate "${input.format.toUpperCase()}" button inside SAER.PK Export modal.`,
      );
    }

    assertSaerCircuitClosed();
    await waitForSaerPacingSlot("standard");
    let download;
    try {
      [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 30_000 }),
        formatBtn.click(),
      ]);
    } finally {
      markSaerRequestCompleted();
    }

    const ext = input.format === "image" ? "zip" : "pdf";
    const filename =
      download.suggestedFilename() ||
      `saer-umrah-export-${Date.now()}.${ext}`;
    const savedPath = join(OUTPUT_ROOT, filename);
    await download.saveAs(savedPath);

    logger.info("SAER.PK native customer export saved", {
      format: input.format,
      selectedRowsTicked,
      savedPath,
    });

    return {
      exportedAtPkt: formatPktTimestamp(),
      format: input.format,
      marginValue: input.marginValue,
      marginType: input.marginType,
      selectedRowsTicked,
      savedPath,
      note: "Downloaded agency-branded white-label sheet via SAER.PK native Export modal.",
    };
  });
}
