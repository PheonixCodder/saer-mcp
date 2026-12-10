import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { createServer as createNetServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  Core,
  ExportAlramlahResult,
  PushAlramlahResult,
  RpcCallContext,
  StatusResult,
} from "../../src/core.js";
import { TaskTracker } from "../../src/patience.js";
import { formatPktTimestamp } from "../../src/platform.js";
import { RemoteCore } from "../../src/remote.js";
import { startCoordinatorServer } from "../../src/server.js";
import { SaerCooldownError } from "../../src/site/pacing.js";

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
      expect(existsSync(tokenFile)).toBe(false);
    }
  });

  it("blocks prototype-chain RPC paths, returns role 'none' on hung/foreign port, and cleans up token atomically (E-080)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "saer-sec-"));
    tempDirs.push(dir);
    const tokenFile = join(dir, "token");

    const owner = await startCoordinatorServer(makeFakeCore(), {
      port: 0,
      tokenFile,
    });
    try {
      const token = readFileSync(tokenFile, "utf8").trim();
      expect(token.length).toBe(48);

      for (const dangerous of ["toString", "constructor", "valueOf"]) {
        const res = await fetch(`http://127.0.0.1:${owner.port}/api/${dangerous}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-saer-token": token,
          },
          body: "{}",
        });
        expect(res.status).toBe(404);
      }
    } finally {
      await owner.close();
      expect(existsSync(tokenFile)).toBe(false);
    }

    // Foreign HTTP server answering /api/health with non-saer name -> role: "none"
    const foreignServer = createHttpServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ name: "other-vendor-mcp" }));
    });
    await new Promise<void>((resolve) => foreignServer.listen(0, "127.0.0.1", resolve));
    const foreignAddr = foreignServer.address();
    const foreignPort = typeof foreignAddr === "object" && foreignAddr ? foreignAddr.port : 0;
    try {
      const probeForeign = await startCoordinatorServer(makeFakeCore(), {
        port: foreignPort,
        probeRetries: 1,
      });
      expect(probeForeign.role).toBe("none");
    } finally {
      foreignServer.closeAllConnections();
      await new Promise<void>((resolve) => foreignServer.close(() => resolve()));
    }

    // Hung TCP listener -> probes fail -> MUST return role: "none", NEVER "client"
    const hungSockets = new Set<Socket>();
    const hungSocketServer = createNetServer((sock) => {
      hungSockets.add(sock);
      sock.once("close", () => hungSockets.delete(sock));
    });
    await new Promise<void>((resolve) => hungSocketServer.listen(0, "127.0.0.1", resolve));
    const hungAddr = hungSocketServer.address();
    const hungPort = typeof hungAddr === "object" && hungAddr ? hungAddr.port : 0;
    try {
      const probeHung = await startCoordinatorServer(makeFakeCore(), {
        port: hungPort,
        probeRetries: 1,
      });
      expect(probeHung.role).toBe("none");
    } finally {
      for (const sock of hungSockets) sock.destroy();
      await new Promise<void>((resolve) => hungSocketServer.close(() => resolve()));
    }
  });

  it("serializes structured COOLDOWN_ACTIVE HTTP 429 and aborts RPC AbortSignal on client disconnect (E-080)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "saer-cd-"));
    tempDirs.push(dir);
    const tokenFile = join(dir, "token");

    let capturedSignal: AbortSignal | undefined;
    let releaseSlowCall: (() => void) | null = null;
    const fakeCore: Core = {
      ...makeFakeCore(),
      async status(): Promise<StatusResult> {
        throw new SaerCooldownError({
          status: 429,
          reason: "Upstream rate limit hit",
          cooldownUntilIso: "2099-01-01T12:00:00.000Z",
          apiPath: "/api/public-packages/flight-board",
        });
      },
      async exportAlramlah(
        _args?: unknown,
        context?: RpcCallContext,
      ): Promise<ExportAlramlahResult> {
        capturedSignal = context?.signal;
        await new Promise<void>((resolve) => {
          releaseSlowCall = resolve;
          context?.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return makeFakeCore().exportAlramlah();
      },
    };

    const owner = await startCoordinatorServer(fakeCore, { port: 0, tokenFile });
    try {
      const token = readFileSync(tokenFile, "utf8").trim();

      // Raw HTTP 429 JSON shape matches runner's VendorCooldownRpcError contract
      const raw429 = await fetch(`http://127.0.0.1:${owner.port}/api/status`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-saer-token": token },
        body: "{}",
      });
      expect(raw429.status).toBe(429);
      const body429 = (await raw429.json()) as {
        code?: string;
        httpStatus?: number;
        cooldownUntilIso?: string;
        reason?: string;
      };
      expect(body429.code).toBe("COOLDOWN_ACTIVE");
      expect(body429.httpStatus).toBe(429);
      expect(body429.cooldownUntilIso).toBe("2099-01-01T12:00:00.000Z");

      // RemoteCore reconstructs SaerCooldownError
      const remote = new RemoteCore(owner.port, tokenFile);
      await expect(remote.status({})).rejects.toBeInstanceOf(SaerCooldownError);

      // Disconnecting HTTP client triggers AbortSignal on long-running RPC call
      const clientReq = httpRequest({
        host: "127.0.0.1",
        port: owner.port,
        path: "/api/exportAlramlah",
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-saer-token": token,
        },
      });
      clientReq.on("error", () => {
        // Expected socket destruction error on client abort
      });
      clientReq.end("{}");

      // Wait for handler entry
      for (let i = 0; i < 40 && !capturedSignal; i++) {
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(capturedSignal).toBeDefined();
      expect(capturedSignal?.aborted).toBe(false);

      clientReq.destroy();
      for (let i = 0; i < 40 && !capturedSignal?.aborted; i++) {
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(capturedSignal?.aborted).toBe(true);
    } finally {
      releaseSlowCall?.();
      await owner.close();
    }
  });

  it("evicts completed TaskTracker entries via TTL & LRU and formats midnight PKT with 00:xx:xx (E-080)", async () => {
    let nowMs = Date.UTC(2026, 11, 9, 10, 0, 0);
    const tracker = new TaskTracker(10, {
      maxCompleted: 2,
      completedTtlMs: 60_000,
      nowFn: () => nowMs,
    });

    const t1 = await tracker.runPatient("task_1", Promise.resolve("a"));
    expect(t1).toBe("a");
    nowMs += 1_000;
    await tracker.runPatient("task_2", Promise.resolve("b"));
    nowMs += 1_000;
    await tracker.runPatient("task_3", Promise.resolve("c"));

    // Only newest 2 completed tasks retained after LRU eviction
    const activeAfterLru = tracker.listCompletedIdsForTests?.();
    if (activeAfterLru) {
      expect(activeAfterLru).toHaveLength(2);
    }

    // Advance past 60s TTL -> all expired completed entries evicted
    nowMs += 120_000;
    const waited = await tracker.waitForTasks(undefined, 1, 10);
    expect(waited.tasks).toHaveLength(0);

    // 19:05:09 UTC = 00:05:09 PKT next day (NEVER 24:05:09 PKT)
    expect(formatPktTimestamp(new Date("2026-12-09T19:05:09Z"))).toBe(
      "2026-12-10 00:05:09 PKT",
    );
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
