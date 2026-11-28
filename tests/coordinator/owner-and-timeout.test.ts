import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  Core,
  ExportAlramlahResult,
  PushAlramlahResult,
  StatusResult,
} from "../../src/core.js";
import { TaskTracker } from "../../src/patience.js";
import { RemoteCore } from "../../src/remote.js";
import { startCoordinatorServer } from "../../src/server.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeFakeCore(): Core {
  return {
    async status(): Promise<StatusResult> {
      return {
        name: "saer-mcp",
        version: "0.1.0",
        role: "owner",
        coordinatorPort: 8789,
        cdpPort: 9335,
        cdpReachable: false,
        autoLoginConfigured: false,
        checkedAtPkt: "2026-11-26 15:00:00 PKT",
        session: null,
        hint: "ok",
      };
    },
    async exportAlramlah(): Promise<ExportAlramlahResult> {
      return {
        exportedAtPkt: "2026-11-27 18:00:00 PKT",
        packageCount: 0,
        totalHotelOptionsCount: 0,
        ticketCount: 0,
        payload: {
          schemaVersion: "al-ramlah-vendor-sync/v2",
          vendor: "saer",
          exportedAtIso: "2026-11-27T18:00:00.000Z",
          packages: [],
          tickets: [],
        },
      };
    },
    async pushAlramlah(): Promise<PushAlramlahResult> {
      return {
        ok: true,
        status: 200,
        syncUrl: "http://localhost:3000/api/admin/vendor-sync",
        pushedAtIso: "2026-11-27T18:00:00.000Z",
        exportedAtPkt: "2026-11-27 18:00:00 PKT",
        packageCount: 0,
        ticketCount: 0,
        response: { synced: true },
      };
    },
  } as Core;
}

describe("Spec 0001: Single-Owner Coordinator & 45s Timeout Shield", () => {
  it("elects owner on ephemeral port, enforces X-Saer-Token, and proxies RemoteCore (covers: AC-1, AC-2)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "saer-coord-"));
    tempDirs.push(dir);
    const tokenFile = join(dir, "token");

    const owner = await startCoordinatorServer(makeFakeCore(), {
      port: 0,
      tokenFile,
    });
    try {
      expect(owner.role).toBe("owner");
      expect(owner.port).toBeGreaterThan(0);

      // Missing token must fail with 401
      const unauth = await fetch(`http://127.0.0.1:${owner.port}/api/status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(unauth.status).toBe(401);

      // Sibling process elects client role
      const sibling = await startCoordinatorServer(makeFakeCore(), {
        port: owner.port,
        tokenFile,
        probeRetries: 2,
      });
      expect(sibling.role).toBe("client");

      // RemoteCore proxies authenticated calls cleanly (including exportAlramlah & pushAlramlah)
      const remote = new RemoteCore(owner.port, tokenFile);
      const res = await remote.status({});
      expect(res.name).toBe("saer-mcp");
      expect(res.role).toBe("client");

      const exported = await remote.exportAlramlah({ optionId: "fl-1#0" });
      expect(exported.payload.schemaVersion).toBe("al-ramlah-vendor-sync/v2");

      const pushed = await remote.pushAlramlah({
        optionIds: ["fl-1#0"],
        includeTickets: true,
      });
      expect(pushed.ok).toBe(true);
      expect(pushed.status).toBe(200);
    } finally {
      await owner.close();
    }
  });

  it("hands off slow tasks via TaskTracker and resolves them in waitForTasks (covers: AC-3)", async () => {
    const tracker = new TaskTracker(40);
    const slow = new Promise<string>((resolve) =>
      setTimeout(() => resolve("completed-result"), 120),
    );

    const first = await tracker.runPatient("saer_status", slow);
    expect(typeof first).toBe("object");
    if (typeof first === "object" && "still_working" in first) {
      expect(first.still_working).toBe(true);
      const waited = await tracker.waitForTasks([first.task_id], 2, 1_500);
      expect(waited.finished).toBe(true);
      expect(waited.tasks[0]?.status).toBe("done");
    } else {
      throw new Error("Expected still_working handoff");
    }
  });
});
