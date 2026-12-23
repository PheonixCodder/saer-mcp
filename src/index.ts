import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { LocalCore, SAER_MCP_VERSION, shapes, type Core } from "./core.js";
import { logger } from "./logger.js";
import { TaskTracker } from "./patience.js";
import { SAER_PLAYBOOK } from "./playbook.js";
import { RemoteCore } from "./remote.js";
import {
  DEFAULT_PORT,
  assertCoordinatorRole,
  startCoordinatorServer,
  type CoordinatorHandle,
} from "./server.js";

const tracker = new TaskTracker(45_000);

function toJsonContent(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  };
}

/**
 * Registers idempotent `SIGINT`/`SIGTERM` handlers so stopping the owner MCP process
 * closes the HTTP coordinator and removes its owned `~/.saer-mcp/token` cleanly.
 */
export function registerShutdownHandlers(
  coord: Pick<CoordinatorHandle, "close">,
  exitFn: (code: number) => void = (code) => process.exit(code),
): () => void {
  let shuttingDown = false;
  const handleShutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    void coord
      .close()
      .catch(() => undefined)
      .finally(() => exitFn(0));
  };
  process.on("SIGINT", handleShutdown);
  process.on("SIGTERM", handleShutdown);
  return () => {
    process.off("SIGINT", handleShutdown);
    process.off("SIGTERM", handleShutdown);
  };
}

export async function main(): Promise<void> {
  const localCore = new LocalCore(DEFAULT_PORT);
  const coord = await startCoordinatorServer(localCore, { port: DEFAULT_PORT });
  assertCoordinatorRole(coord);
  const core: Core =
    coord.role === "client" ? new RemoteCore(coord.port) : localCore;

  registerShutdownHandlers(coord);

  logger.info("saer-mcp coordinator initialized", {
    role: coord.role,
    port: coord.port,
    version: SAER_MCP_VERSION,
    transport: "direct_http",
  });

  const server = new McpServer({
    name: "saer-mcp",
    version: SAER_MCP_VERSION,
  });

  server.registerResource(
    "saer-playbook",
    "saer://playbook",
    {
      title: "SAER.PK Agent Portal Operational Playbook",
      description:
        "Direct HTTP v2.1 rules, Bearer JWT rotation, rolling hourly quota guards, portal provenance, and read-only safety invariants for api.saer.pk.",
      mimeType: "text/markdown",
    },
    async () => ({
      contents: [
        {
          uri: "saer://playbook",
          mimeType: "text/markdown",
          text: SAER_PLAYBOOK,
        },
      ],
    }),
  );

  server.registerTool(
    "saer_status",
    {
      title: "SAER.PK Portal Status (Direct HTTP v2.1)",
      description:
        "Call this first. Checks single-owner coordinator (:8789), direct HTTP Bearer JWT health, rolling hourly quota usage, :59..:03 reload window, active agency balance, and Profile > Markup.",
      inputSchema: shapes.status,
    },
    async (args) =>
      toJsonContent(await tracker.runPatient("saer_status", core.status(args))),
  );

  server.registerTool(
    "saer_inventory_summary",
    {
      title: "SAER.PK Live Inventory & Hotel Catalog Summary",
      description:
        "Catalog of live departure dates, gateways, airlines, Makkah/Madinah roads, and contracted Haramain hotels (filterable by city, road, max distance, and walking-only).",
      inputSchema: shapes.inventorySummary,
    },
    async (args) =>
      toJsonContent(
        await tracker.runPatient(
          "saer_inventory_summary",
          core.inventorySummary(args),
        ),
      ),
  );

  server.registerTool(
    "saer_wait",
    {
      title: "Wait for Background SAER.PK Task",
      description:
        "Polls background task_id(s) returned by the 45s timeout shield until finished.",
      inputSchema: {
        task_ids: z.array(z.string()).optional(),
        timeout_seconds: z.number().min(1).max(40).default(35),
      },
    },
    async (args) =>
      toJsonContent(
        await tracker.waitForTasks(args.task_ids, args.timeout_seconds),
      ),
  );

  server.registerTool(
    "saer_packages_search",
    {
      title: "Search SAER.PK Full Umrah Packages (All Flights)",
      description:
        "Searches and ranks Full Umrah Packages from SAER.PK's All Flights board by origin/airline aliases, dates, duration, room tiers, Haram distance, Makkah/Madinah road, hotels, family counts, Ziyarat, and margin guard.",
      inputSchema: shapes.packagesSearch,
    },
    async (args) =>
      toJsonContent(
        await tracker.runPatient(
          "saer_packages_search",
          core.packagesSearch(args),
        ),
      ),
  );

  server.registerTool(
    "saer_land_packages_search",
    {
      title: "Search SAER.PK Land Umrah Packages (Without Flight)",
      description:
        "Searches custom-date SAER.PK Without-Flight Land Packages (hotels, visa, transport) with Jeddah/Madinah entry & exit and custom Makkah/Madinah night splits.",
      inputSchema: shapes.landPackagesSearch,
    },
    async (args) =>
      toJsonContent(
        await tracker.runPatient(
          "saer_land_packages_search",
          core.landPackagesSearch(args),
        ),
      ),
  );

  server.registerTool(
    "saer_packages_compare",
    {
      title: "Compare SAER.PK Umrah Packages Side-by-Side",
      description:
        "Compares selected SAER.PK Umrah packageIds apples-to-apples on a chosen room tier and family composition.",
      inputSchema: shapes.packagesCompare,
    },
    async (args) =>
      toJsonContent(
        await tracker.runPatient(
          "saer_packages_compare",
          core.packagesCompare(args),
        ),
      ),
  );

  server.registerTool(
    "saer_package_details",
    {
      title: "Expand All Hotel Packages for a SAER.PK Flight",
      description:
        "Fetches the complete hotel combination matrix and hotel metadata (distance, walking time, road, address, shuttle) for a specific flightId.",
      inputSchema: shapes.packageDetails,
    },
    async (args) =>
      toJsonContent(
        await tracker.runPatient(
          "saer_package_details",
          core.packageDetails(args),
        ),
      ),
  );

  server.registerTool(
    "saer_package_verify_price",
    {
      title: "Verify Live SAER.PK Checkout Price (Read-Only)",
      description:
        "Runs SAER.PK's read-only live price check (POST /api/public-packages/search with_flight: true) for a specific flight, party composition, and mixed-room distribution.",
      inputSchema: shapes.packageVerifyPrice,
    },
    async (args) =>
      toJsonContent(
        await tracker.runPatient(
          "saer_package_verify_price",
          core.packageVerifyPrice(args),
        ),
      ),
  );

  server.registerTool(
    "saer_tickets_search",
    {
      title: "Search SAER.PK Group Air Tickets",
      description:
        "Searches and ranks /api/flights/agency group tickets in a single quota-safe call with directional sectors, airline aliases, legs[]-derived stops, baggage, meal, and Adult/Child/Infant fares.",
      inputSchema: shapes.ticketsSearch,
    },
    async (args) =>
      toJsonContent(
        await tracker.runPatient("saer_tickets_search", core.ticketsSearch(args)),
      ),
  );

  server.registerTool(
    "saer_package_vs_ticket",
    {
      title: "Evaluate Full Umrah Package vs DIY Land + Group Ticket",
      description:
        "Computes implied land cost inside a Full Umrah Package and exact savings vs pairing a Land Package + Group Ticket separately.",
      inputSchema: shapes.packageVsTicket,
    },
    async (args) =>
      toJsonContent(
        await tracker.runPatient(
          "saer_package_vs_ticket",
          core.packageVsTicket(args),
        ),
      ),
  );

  server.registerTool(
    "saer_package_export",
    {
      title: "Download SAER.PK Native White-Label Customer Export",
      description:
        "Triggers SAER.PK's non-destructive Export modal (PDF or Image ZIP) with custom margin and saves to ~/.saer-mcp/exports/.",
      inputSchema: shapes.packageExport,
    },
    async (args) =>
      toJsonContent(
        await tracker.runPatient("saer_package_export", core.packageExport(args)),
      ),
  );

  server.registerTool(
    "saer_format_quote",
    {
      title: "Format Client-Safe Al Ramlah WhatsApp Quote",
      description:
        "Formats a wholesale-redacted (CONST-SEC-03) Al Ramlah Travels WhatsApp quote for a SAER.PK Umrah package or Group Ticket.",
      inputSchema: shapes.formatQuote,
    },
    async (args) =>
      toJsonContent(
        await tracker.runPatient("saer_format_quote", core.formatQuote(args)),
      ),
  );

  server.registerTool(
    "saer_export_alramlah",
    {
      title: "Export SAER.PK Inventory to Al Ramlah Vendor Sync v2.1 JSON",
      description:
        "Exports normalized SAER.PK Umrah packages (with selective scope: summary, deep_flights, tickets, land_only, hotel_stays, full), portal provenance hashes, CWB/Infant pricing, 12h SAR hotel tariffs, and discount canary into al-ramlah-vendor-sync/v2.1 JSON.",
      inputSchema: shapes.exportAlramlah,
    },
    async (args) =>
      toJsonContent(
        await tracker.runPatient(
          "saer_export_alramlah",
          core.exportAlramlah(args),
        ),
      ),
  );

  server.registerTool(
    "saer_push_alramlah",
    {
      title: "Push SAER.PK Inventory to Al Ramlah Travels Admin Sync API",
      description:
        "Builds an al-ramlah-vendor-sync/v2.1 batch payload and POSTs it with Bearer authentication to Al Ramlah Travels' /api/admin/vendor-sync endpoint (ALRAMLAH_SYNC_URL / ALRAMLAH_SYNC_TOKEN).",
      inputSchema: shapes.pushAlramlah,
    },
    async (args) =>
      toJsonContent(
        await tracker.runPatient("saer_push_alramlah", core.pushAlramlah(args)),
      ),
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  main().catch((err: unknown) => {
    logger.error("saer-mcp fatal startup error", {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  });
}
