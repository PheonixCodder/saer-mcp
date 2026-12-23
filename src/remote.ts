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
  RpcCallContext,
  StatusResult,
} from "./core.js";
import type { PackageVsTicketAnalysis } from "./domain/land-cost.js";
import {
  DEFAULT_PORT,
  TOKEN_FILE,
  TOKEN_HEADER,
  readTokenFromFile,
} from "./server.js";
import type { PackageExportResult } from "./site/export.js";
import {
  SaerAuthExpiredError,
  SaerCooldownError,
  SaerTransientReloadError,
} from "./site/pacing.js";
import type { TicketsSearchOutput } from "./site/tickets.js";

const DEFAULT_REMOTE_RPC_TIMEOUT_MS = 300_000;

export class RemoteCore implements Core {
  constructor(
    private readonly port: number = DEFAULT_PORT,
    private readonly tokenFile: string = TOKEN_FILE,
  ) {}

  private async call<T>(
    method: string,
    args: unknown,
    context?: RpcCallContext,
  ): Promise<T> {
    const token = readTokenFromFile(this.tokenFile);
    const timeoutSignal = AbortSignal.timeout(DEFAULT_REMOTE_RPC_TIMEOUT_MS);
    const signal = context?.signal
      ? AbortSignal.any([timeoutSignal, context.signal])
      : timeoutSignal;

    const res = await fetch(`http://127.0.0.1:${this.port}/api/${method}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [TOKEN_HEADER]: token,
      },
      body: JSON.stringify(args ?? {}),
      signal,
    });

    const rawText = await res.text();
    let data: {
      error?: string;
      code?: string;
      failureKind?: "waf_cooldown" | "totp_required" | "quota_cap" | "transient_reload" | "auth_expired";
      httpStatus?: number;
      cooldownUntilIso?: string;
      deferredUntilIso?: string;
      retryAfterSeconds?: number | null;
      quotaLimited?: boolean;
      reason?: string;
    } = {};
    if (rawText.trim().length > 0) {
      try {
        data = JSON.parse(rawText) as typeof data;
      } catch {
        data = { error: rawText.trim() };
      }
    }

    if (!res.ok) {
      if (res.status === 502 && data.code === "TRANSIENT_RELOAD") {
        throw new SaerTransientReloadError({
          apiPath: `/api/${method}`,
          deferredUntilIso:
            typeof data.deferredUntilIso === "string"
              ? data.deferredUntilIso
              : new Date(Date.now() + 4 * 60_000).toISOString(),
          reason: data.reason ?? data.error,
        });
      }
      if (
        res.status === 429 &&
        data.code === "COOLDOWN_ACTIVE" &&
        typeof data.cooldownUntilIso === "string"
      ) {
        const failureKind =
          data.failureKind === "totp_required" ||
          data.failureKind === "quota_cap" ||
          data.failureKind === "waf_cooldown"
            ? data.failureKind
            : undefined;
        throw new SaerCooldownError({
          status:
            typeof data.httpStatus === "number" &&
            Number.isFinite(data.httpStatus)
              ? data.httpStatus
              : 429,
          reason:
            typeof data.reason === "string" && data.reason.trim()
              ? data.reason
              : (data.error ?? "COOLDOWN_ACTIVE"),
          cooldownUntilIso: data.cooldownUntilIso,
          apiPath: `/api/${method}`,
          retryAfterSeconds: data.retryAfterSeconds ?? null,
          failureKind,
          quotaLimited: Boolean(data.quotaLimited),
        });
      }
      if (res.status === 401 && data.code === "AUTH_EXPIRED") {
        throw new SaerAuthExpiredError(
          data.error ?? "SAER.PK authentication expired.",
          { apiPath: `/api/${method}` },
        );
      }
      throw new Error(
        data.error ?? `saer-mcp owner process answered HTTP ${res.status}`,
      );
    }
    return data as T;
  }

  status: Core["status"] = async (args, context) => {
    const res = await this.call<StatusResult>("status", args, context);
    return { ...res, role: "client" };
  };
  inventorySummary: Core["inventorySummary"] = (args, context) =>
    this.call<InventorySummaryResult>("inventorySummary", args, context);
  packagesSearch: Core["packagesSearch"] = (args, context) =>
    this.call<PackagesSearchResult>("packagesSearch", args, context);
  landPackagesSearch: Core["landPackagesSearch"] = (args, context) =>
    this.call<PackagesSearchResult>("landPackagesSearch", args, context);
  packagesCompare: Core["packagesCompare"] = (args, context) =>
    this.call<PackagesCompareResult>("packagesCompare", args, context);
  packageDetails: Core["packageDetails"] = (args, context) =>
    this.call<PackageDetailsResult>("packageDetails", args, context);
  packageVerifyPrice: Core["packageVerifyPrice"] = (args, context) =>
    this.call<PackageVerifyPriceResult>("packageVerifyPrice", args, context);
  ticketsSearch: Core["ticketsSearch"] = (args, context) =>
    this.call<TicketsSearchOutput>("ticketsSearch", args, context);
  packageVsTicket: Core["packageVsTicket"] = (args, context) =>
    this.call<PackageVsTicketAnalysis>("packageVsTicket", args, context);
  packageExport: Core["packageExport"] = (args, context) =>
    this.call<PackageExportResult>("packageExport", args, context);
  formatQuote: Core["formatQuote"] = (args, context) =>
    this.call<FormatQuoteResult>("formatQuote", args, context);
  exportAlramlah: Core["exportAlramlah"] = (args, context) =>
    this.call<ExportAlramlahResult>("exportAlramlah", args, context);
  exportSummary: Core["exportSummary"] = (args, context) =>
    this.call<ExportAlramlahResult>("exportSummary", args, context);
  exportDeepFlights: Core["exportDeepFlights"] = (args, context) =>
    this.call<ExportAlramlahResult>("exportDeepFlights", args, context);
  exportTickets: Core["exportTickets"] = (args, context) =>
    this.call<ExportAlramlahResult>("exportTickets", args, context);
  exportLandPackages: Core["exportLandPackages"] = (args, context) =>
    this.call<ExportAlramlahResult>("exportLandPackages", args, context);
  exportHotelStays: Core["exportHotelStays"] = (args, context) =>
    this.call<ExportAlramlahResult>("exportHotelStays", args, context);
  pushAlramlah: Core["pushAlramlah"] = (args, context) =>
    this.call<PushAlramlahResult>("pushAlramlah", args, context);
}
