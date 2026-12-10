import { LocalCore, type Core } from "./core.js";
import type { RoomType } from "./domain/pricing.js";
import { logger } from "./logger.js";
import { RemoteCore } from "./remote.js";
import { DEFAULT_PORT, startCoordinatorServer } from "./server.js";

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(`--${name}`);
  return idx !== -1 ? args[idx + 1] : undefined;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(`--${name}`);
}

async function main(): Promise<void> {
  const [, , cmd = "status", ...rest] = process.argv;
  const localCore = new LocalCore(DEFAULT_PORT);
  const coord = await startCoordinatorServer(localCore, { port: DEFAULT_PORT });
  if (coord.role === "none") {
    throw new Error(
      `Port ${coord.port} is already occupied by an unresponsive or non-saer-mcp process; refusing uncoordinated CLI execution.`,
    );
  }
  const core: Core =
    coord.role === "client" ? new RemoteCore(coord.port) : localCore;

  let output: unknown;
  try {
    switch (cmd) {
    case "status":
      output = await core.status({ includePlaybook: false });
      break;
    case "inventory":
      output = await core.inventorySummary({
        city: getFlag(rest, "city") as "Makkah" | "Madinah" | undefined,
        roadQuery: getFlag(rest, "road"),
        maxDistanceMeters: getFlag(rest, "max-distance")
          ? Number(getFlag(rest, "max-distance"))
          : undefined,
        walkingOnly: hasFlag(rest, "walking-only"),
        origin: getFlag(rest, "origin"),
      });
      break;
    case "packages": {
      const daysFlag = getFlag(rest, "days") ? Number(getFlag(rest, "days")) : undefined;
      const bandsRaw = getFlag(rest, "bands");
      const roomsRaw = getFlag(rest, "rooms");
      output = await core.packagesSearch({
        origin: getFlag(rest, "origin"),
        routePattern: getFlag(rest, "route"),
        airline: getFlag(rest, "airline"),
        departureDateFrom: getFlag(rest, "from"),
        departureDateTo: getFlag(rest, "to"),
        minDays: daysFlag,
        maxDays: daysFlag,
        roomTypes: roomsRaw
          ? (roomsRaw.split(",").map((s) => s.trim().toLowerCase()) as RoomType[])
          : undefined,
        distanceBandsMeters: bandsRaw
          ? bandsRaw.split(",").map((n) => Number(n.trim())).filter((n) => n > 0)
          : undefined,
        maxMakkahDistanceMeters: getFlag(rest, "max-distance")
          ? Number(getFlag(rest, "max-distance"))
          : undefined,
        walkingOnly: hasFlag(rest, "walking-only"),
        groupByFlight: hasFlag(rest, "group-by-flight"),
        maxRetailPerAdultPkr: getFlag(rest, "max-price")
          ? Number(getFlag(rest, "max-price"))
          : undefined,
        markupPkr: getFlag(rest, "markup") ? Number(getFlag(rest, "markup")) : 0,
        limit: getFlag(rest, "limit") ? Number(getFlag(rest, "limit")) : 15,
      });
      break;
    }
    case "land":
      output = await core.landPackagesSearch({
        landingCity: (getFlag(rest, "landing") as "Jeddah" | "Madinah") ?? "Jeddah",
        returnFromCity: (getFlag(rest, "return-from") as "Jeddah" | "Madinah") ?? "Jeddah",
        departureDate: getFlag(rest, "from") ?? "2026-12-06",
        returnDate: getFlag(rest, "to") ?? "2026-12-21",
        makkahNights: Number(getFlag(rest, "makkah-nights") ?? 8),
        madinahNights: Number(getFlag(rest, "madinah-nights") ?? 7),
        adults: Number(getFlag(rest, "adults") ?? 2),
        childrenWithBed: Number(getFlag(rest, "children") ?? 0),
        childrenWithoutBed: Number(getFlag(rest, "children-no-bed") ?? 0),
        infants: Number(getFlag(rest, "infants") ?? 0),
        isSharing: hasFlag(rest, "sharing"),
        rooms: Number(getFlag(rest, "rooms") ?? 1),
        markupPkr: getFlag(rest, "markup") ? Number(getFlag(rest, "markup")) : 0,
      });
      break;
    case "tickets":
      output = await core.ticketsSearch({
        sector: getFlag(rest, "sector"),
        airline: getFlag(rest, "airline"),
        markupPkr: getFlag(rest, "markup") ? Number(getFlag(rest, "markup")) : 0,
        limit: getFlag(rest, "limit") ? Number(getFlag(rest, "limit")) : 15,
      });
      break;
    case "vs-ticket":
      output = await core.packageVsTicket({
        fullPackageName: getFlag(rest, "name") ?? "Full Umrah Package",
        fullPackageNetPerAdultPkr: Number(getFlag(rest, "full") ?? 250000),
        groupTicketNetPerAdultPkr: Number(getFlag(rest, "ticket") ?? 160000),
        landPackageNetPerAdultPkr: getFlag(rest, "land")
          ? Number(getFlag(rest, "land"))
          : undefined,
        adults: Number(getFlag(rest, "adults") ?? 1),
        children: Number(getFlag(rest, "children") ?? 0),
      });
      break;
    default:
      throw new Error(
        `Unknown command "${cmd}". Usage: npm run cli -- status | inventory | packages | land | tickets | vs-ticket`,
      );
    }
  } finally {
    await coord.close();
  }

  process.stderr.write(`${JSON.stringify(output, null, 2)}\n`);
  process.exit(0);
}

main().catch((err: unknown) => {
  logger.error("CLI error", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
