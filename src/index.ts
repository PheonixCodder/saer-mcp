import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { LocalCore, shapes, type Core } from "./core.js";
import { logger } from "./logger.js";
import { TaskTracker } from "./patience.js";
import { SAER_PLAYBOOK } from "./playbook.js";
import { RemoteCore } from "./remote.js";
import { DEFAULT_PORT, startCoordinatorServer } from "./server.js";

const tracker = new TaskTracker(45_000);

function toJsonContent(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  };
}

async function main(): Promise<void> {
  const localCore = new LocalCore(DEFAULT_PORT);
  const coord = await startCoordinatorServer(localCore, { port: DEFAULT_PORT });
  if (coord.role === "none") {
    throw new Error(
      `Port ${coord.port} is already occupied by an unresponsive or non-saer-mcp process; refusing uncoordinated startup.`,
    );
  }
  const core: Core =
    coord.role === "client" ? new RemoteCore(coord.port) : localCore;

  logger.info("saer-mcp coordinator initialized", {
    role: coord.role,
    port: coord.port,
  });

  const server = new McpServer({
    name: "saer-mcp",
    version: "0.1.0",
  });

  server.registerResource(
    "saer-playbook",
    "saer://playbook",
    {
      title: "SAER.PK Agent Portal Operational Playbook",
      description:
        "Domain rules, 2FA session recovery, portal markup stripping, and read-only safety invariants for agent.saer.pk.",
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
      title: "SAER.PK Portal Status",
      description:
        "Call this first. Checks Chrome CDP (:9335), single-owner coordinator (:8789), active agent.saer.pk session, read-only LEDGER balance, and active Profile > Markup.",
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
        "Instant <1s catalog of all live departure dates, gateways, airlines, Makkah/Madinah roads, and the 72-hotel directory (filterable by city, road, max distance, and walking-only).",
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
        "Searches and ranks Full Umrah Packages from SAER.PK's All Flights board by origin/airline aliases, dates, duration, room tiers, Haram distance, Makkah/Madinah road, hotels, family counts, Ziyarat, and margin guard with near-miss diagnostics.",
      inputSchema: shapes.packagesSearch,
    },
    async (args) =>
      toJsonContent(
        await tracker.runPatient("saer_packages_search", core.packagesSearch(args)),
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
        await tracker.runPatient("saer_packages_compare", core.packagesCompare(args)),
      ),
  );

  server.registerTool(
    "saer_package_details",
    {
      title: "Expand All Hotel Packages for a SAER.PK Flight",
      description:
        "Fetches the complete hotel combination matrix (e.g., all 512 rows) and hotel metadata (distance, walking time, road, address, shuttle) for a specific flightId.",
      inputSchema: shapes.packageDetails,
    },
    async (args) =>
      toJsonContent(
        await tracker.runPatient("saer_package_details", core.packageDetails(args)),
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
        "Searches and ranks /group-tickets with origin-anchored directional sectors, airline aliases, dates, trip duration, baggage, meal, Adult/Child/Infant-on-request fares, and near-miss diagnostics.",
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
      title: "Export Packages & Tickets to Al Ramlah Vendor Sync v2 JSON",
      description:
        "Exports normalized SAER.PK Umrah packages (All flights & Without flight), Group Air Tickets, optional compact Flight-Matrix grouping (groupByFlightMatrix: true), and Haramain hotel directory (includeCalculatorCatalog: true) into al-ramlah-vendor-sync/v2 JSON. Enforces concurrency = 1 paced expansion capped at maxFlightsToExpand (1..15, default 5) or exact flightIds (max 15).",
      inputSchema: shapes.exportAlramlah,
    },
    async (args) =>
      toJsonContent(
        await tracker.runPatient("saer_export_alramlah", core.exportAlramlah(args)),
      ),
  );

  server.registerTool(
    "saer_push_alramlah",
    {
      title: "Push SAER.PK Inventory to Al Ramlah Travels Admin Sync API",
      description:
        "Builds an al-ramlah-vendor-sync/v2 batch payload (packages[], optional hotelOptions[] Flight-Matrix, tickets[], optional calculatorCatalog.hotels[]) and POSTs it with Bearer authentication to Al Ramlah Travels' /api/admin/vendor-sync endpoint (ALRAMLAH_SYNC_URL / ALRAMLAH_SYNC_TOKEN).",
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

main().catch((err: unknown) => {
  logger.error("saer-mcp fatal startup error", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
