import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { join } from "node:path";
import { z } from "zod";
import {
  SAER_MCP_VERSION,
  shapes,
  type Core,
  type RpcCallContext,
} from "./core.js";
import { redactSecrets } from "./logger.js";
import { HOME_DIR, writeFileAtomicSync } from "./platform.js";
import {
  SaerAuthExpiredError,
  SaerCooldownError,
  SaerTransientReloadError,
} from "./site/pacing.js";

export const DEFAULT_PORT = Number(process.env.SAER_MCP_PORT ?? 8789);
export const TOKEN_FILE = join(HOME_DIR, "token");
export const HEALTH_NAME = "saer-mcp";
export const TOKEN_HEADER = "x-saer-token";
export const MIN_TOKEN_LENGTH = 24;

export type CoordinatorRole = "owner" | "client" | "none";

export interface CoordinatorHandle {
  role: CoordinatorRole;
  port: number;
  server?: Server;
  close: () => Promise<void>;
}

const RPC_METHODS: Readonly<Record<keyof Core, true>> = {
  status: true,
  inventorySummary: true,
  packagesSearch: true,
  landPackagesSearch: true,
  packagesCompare: true,
  packageDetails: true,
  packageVerifyPrice: true,
  ticketsSearch: true,
  packageVsTicket: true,
  packageExport: true,
  formatQuote: true,
  exportAlramlah: true,
  exportSummary: true,
  exportDeepFlights: true,
  exportTickets: true,
  exportLandPackages: true,
  exportHotelStays: true,
  pushAlramlah: true,
};

export function assertCoordinatorRole(coord: CoordinatorHandle): void {
  if (coord.role === "none") {
    throw new Error(
      `Port ${coord.port} is already occupied by an unresponsive or non-saer-mcp process; refusing uncoordinated startup.`,
    );
  }
}

export function readTokenFromFile(tokenFile: string = TOKEN_FILE): string {
  const token = readFileSync(tokenFile, "utf8").trim();
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new Error(
      `Coordinator token in ${tokenFile} is shorter than ${MIN_TOKEN_LENGTH} characters.`,
    );
  }
  return token;
}

const sendJson = (res: ServerResponse, code: number, data: unknown): void => {
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(data));
};

function readBody(req: IncomingMessage, limitBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error("Request body exceeds maximum size."));
        req.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function tokensMatch(
  expectedHex: string,
  candidate: string | undefined,
): boolean {
  if (!candidate || candidate.length < MIN_TOKEN_LENGTH) return false;
  const a = Buffer.from(expectedHex, "utf8");
  const b = Buffer.from(candidate, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function startCoordinatorServer(
  core: Core,
  options?: { port?: number; tokenFile?: string; probeRetries?: number },
): Promise<CoordinatorHandle> {
  const port = options?.port ?? DEFAULT_PORT;
  const tokenFile = options?.tokenFile ?? TOKEN_FILE;
  const probeRetries = options?.probeRetries ?? 6;
  const token = randomBytes(24).toString("hex");
  const allowedHosts = new Set([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `[::1]:${port}`,
  ]);

  const server = createServer(async (req, res) => {
    const abortController = new AbortController();
    let requestCompleted = false;
    const onAborted = () => {
      if (!requestCompleted) {
        abortController.abort(new Error("RPC client aborted request."));
      }
    };
    const onResClose = () => {
      if (!requestCompleted && !res.writableEnded) {
        abortController.abort(
          new Error("RPC client disconnected before response completed."),
        );
      }
    };
    req.on("aborted", onAborted);
    res.on("close", onResClose);

    try {
      if (!allowedHosts.has(req.headers.host ?? "")) {
        requestCompleted = true;
        return sendJson(res, 403, { error: "Forbidden host header." });
      }
      const url = new URL(req.url ?? "/", `http://${req.headers.host}`);

      if (req.method === "GET" && url.pathname === "/api/health") {
        requestCompleted = true;
        return sendJson(res, 200, {
          name: HEALTH_NAME,
          version: SAER_MCP_VERSION,
          transport: "direct_http",
        });
      }

      const rawHeader = req.headers[TOKEN_HEADER];
      const providedToken = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
      if (!tokensMatch(token, providedToken)) {
        requestCompleted = true;
        return sendJson(res, 401, {
          error: `Missing or invalid ${TOKEN_HEADER}.`,
        });
      }

      const rawMethod = url.pathname.match(/^\/api\/(\w+)$/)?.[1];
      if (
        req.method === "POST" &&
        rawMethod &&
        Object.hasOwn(RPC_METHODS, rawMethod)
      ) {
        const method = rawMethod as keyof Core;
        if (typeof core[method] !== "function") {
          requestCompleted = true;
          return sendJson(res, 404, { error: "Endpoint not found." });
        }
        const raw = (await readBody(req, 1024 * 1024)).toString("utf8") || "{}";
        const rawShapes = shapes as Record<string, z.ZodRawShape | undefined>;
        const shape = rawShapes[method];
        const parsedArgs = shape
          ? z.object(shape).parse(JSON.parse(raw))
          : undefined;
        const fn = core[method] as (
          arg: unknown,
          context?: RpcCallContext,
        ) => Promise<unknown>;
        const result = await fn.call(core, parsedArgs, {
          signal: abortController.signal,
        });
        requestCompleted = true;
        if (!res.writableEnded && !abortController.signal.aborted) {
          return sendJson(res, 200, result);
        }
        return;
      }

      requestCompleted = true;
      if (!res.writableEnded) {
        sendJson(res, 404, { error: "Endpoint not found." });
      }
    } catch (err: unknown) {
      requestCompleted = true;
      if (res.writableEnded) return;
      if (err instanceof SaerTransientReloadError) {
        sendJson(res, 502, {
          error: redactSecrets(err.message),
          code: "TRANSIENT_RELOAD",
          failureKind: "transient_reload",
          httpStatus: 502,
          deferredUntilIso: err.deferredUntilIso,
          reason: redactSecrets(err.reason),
        });
        return;
      }
      if (err instanceof SaerCooldownError) {
        const httpStatus = typeof err.status === "number" ? err.status : 429;
        sendJson(res, 429, {
          error: redactSecrets(`HTTP ${httpStatus}: ${err.message}`),
          code: "COOLDOWN_ACTIVE",
          failureKind: err.failureKind,
          httpStatus,
          cooldownUntilIso: err.cooldownUntilIso,
          retryAfterSeconds: err.retryAfterSeconds ?? null,
          quotaLimited: err.quotaLimited,
          reason: redactSecrets(err.reason),
        });
        return;
      }
      if (err instanceof SaerAuthExpiredError) {
        sendJson(res, 401, {
          error: redactSecrets(err.message),
          code: "AUTH_EXPIRED",
          failureKind: "auth_expired",
          httpStatus: 401,
        });
        return;
      }
      const message =
        err instanceof z.ZodError
          ? err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
          : err instanceof Error
            ? err.message
            : String(err);
      sendJson(res, 400, { error: redactSecrets(message) });
    } finally {
      req.off("aborted", onAborted);
      res.off("close", onResClose);
    }
  });

  const bound = await new Promise<boolean>((resolve) => {
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => resolve(true));
  });

  if (bound) {
    const addr = server.address();
    const actualPort =
      typeof addr === "object" && addr !== null ? addr.port : port;
    allowedHosts.add(`127.0.0.1:${actualPort}`);
    allowedHosts.add(`localhost:${actualPort}`);
    allowedHosts.add(`[::1]:${actualPort}`);

    writeFileAtomicSync(tokenFile, token, 0o600);

    const removeOwnedToken = (): void => {
      try {
        if (
          existsSync(tokenFile) &&
          readFileSync(tokenFile, "utf8").trim() === token
        ) {
          unlinkSync(tokenFile);
        }
      } catch {
        // Ignore cleanup errors on exit
      }
    };

    return {
      role: "owner",
      port: actualPort,
      server,
      close: () =>
        new Promise<void>((resolve) => {
          removeOwnedToken();
          server.closeIdleConnections();
          server.close(() => resolve());
        }),
    };
  }

  for (let attempt = 0; attempt < probeRetries; attempt++) {
    const health = (await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(2_500),
    }).then(
      async (r) => (r.ok ? (r.json() as Promise<{ name?: string }>) : null),
      () => null,
    )) as { name?: string } | null;

    if (health?.name === HEALTH_NAME) {
      return { role: "client", port, close: async () => undefined };
    }
    if (health) {
      return { role: "none", port, close: async () => undefined };
    }
    await new Promise((r) => setTimeout(r, 800));
  }

  return { role: "none", port, close: async () => undefined };
}
