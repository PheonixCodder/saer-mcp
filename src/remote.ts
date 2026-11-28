import { readFileSync } from "node:fs";
import type {
  Core,
  ExportAlramlahResult,
  FormatQuoteResult,
  InventorySummaryResult,
  PackageDetailsResult,
  PackageVerifyPriceResult,
  PackagesCompareResult,
  PackagesSearchResult,
  PushAlramlahResult,
  StatusResult,
} from "./core.js";
import type { PackageVsTicketAnalysis } from "./domain/land-cost.js";
import { DEFAULT_PORT, TOKEN_FILE } from "./server.js";
import type { PackageExportResult } from "./site/export.js";
import type { TicketsSearchOutput } from "./site/tickets.js";

export class RemoteCore implements Core {
  constructor(
    private readonly port: number = DEFAULT_PORT,
    private readonly tokenFile: string = TOKEN_FILE,
  ) {}

  private async call<T>(method: string, args: unknown): Promise<T> {
    const token = readFileSync(this.tokenFile, "utf8").trim();
    const res = await fetch(`http://127.0.0.1:${this.port}/api/${method}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-saer-token": token,
      },
      body: JSON.stringify(args ?? {}),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      throw new Error(
        data.error ?? `saer-mcp owner process answered HTTP ${res.status}`,
      );
    }
    return data as T;
  }

  status: Core["status"] = async (args) => {
    const res = await this.call<StatusResult>("status", args);
    return { ...res, role: "client" };
  };
  inventorySummary: Core["inventorySummary"] = (args) =>
    this.call<InventorySummaryResult>("inventorySummary", args);
  packagesSearch: Core["packagesSearch"] = (args) =>
    this.call<PackagesSearchResult>("packagesSearch", args);
  landPackagesSearch: Core["landPackagesSearch"] = (args) =>
    this.call<PackagesSearchResult>("landPackagesSearch", args);
  packagesCompare: Core["packagesCompare"] = (args) =>
    this.call<PackagesCompareResult>("packagesCompare", args);
  packageDetails: Core["packageDetails"] = (args) =>
    this.call<PackageDetailsResult>("packageDetails", args);
  packageVerifyPrice: Core["packageVerifyPrice"] = (args) =>
    this.call<PackageVerifyPriceResult>("packageVerifyPrice", args);
  ticketsSearch: Core["ticketsSearch"] = (args) =>
    this.call<TicketsSearchOutput>("ticketsSearch", args);
  packageVsTicket: Core["packageVsTicket"] = (args) =>
    this.call<PackageVsTicketAnalysis>("packageVsTicket", args);
  packageExport: Core["packageExport"] = (args) =>
    this.call<PackageExportResult>("packageExport", args);
  formatQuote: Core["formatQuote"] = (args) =>
    this.call<FormatQuoteResult>("formatQuote", args);
  exportAlramlah: Core["exportAlramlah"] = (args) =>
    this.call<ExportAlramlahResult>("exportAlramlah", args);
  pushAlramlah: Core["pushAlramlah"] = (args) =>
    this.call<PushAlramlahResult>("pushAlramlah", args);
}
