import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { join } from "node:path";
import { z } from "zod";
import { shapes, type Core } from "./core.js";
import { HOME_DIR } from "./platform.js";

export const DEFAULT_PORT = Number(process.env.SAER_MCP_PORT ?? 8789);
export const TOKEN_FILE = join(HOME_DIR, "token");

export type CoordinatorRole = "owner" | "client" | "none";

export interface CoordinatorHandle {
  role: CoordinatorRole;
  port: number;
  server?: Server;
  close: () => Promise<void>;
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
  if (!candidate) return false;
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
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  const server = createServer(async (req, res) => {
    try {
      if (!allowedHosts.has(req.headers.host ?? "")) {
        return sendJson(res, 403, { error: "Forbidden host header." });
      }
      const url = new URL(req.url ?? "/", `http://${req.headers.host}`);

      if (req.method === "GET" && url.pathname === "/api/health") {
        return sendJson(res, 200, { name: "saer-mcp", version: "0.1.0" });
      }

      const rawHeader = req.headers["x-saer-token"];
      const providedToken = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
      if (!tokensMatch(token, providedToken)) {
        return sendJson(res, 401, { error: "Missing or invalid x-saer-token." });
      }

      const method = url.pathname.match(/^\/api\/(\w+)$/)?.[1] as
        | keyof Core
        | undefined;
      if (req.method === "POST" && method && typeof core[method] === "function") {
        const raw = (await readBody(req, 1024 * 1024)).toString("utf8") || "{}";
        const rawShapes = shapes as Record<string, z.ZodRawShape | undefined>;
        const shape = rawShapes[method];
        const parsedArgs = shape
          ? z.object(shape).parse(JSON.parse(raw))
          : undefined;
        const fn = core[method] as (arg: unknown) => Promise<unknown>;
        return sendJson(res, 200, await fn.call(core, parsedArgs));
      }

      sendJson(res, 404, { error: "Endpoint not found." });
    } catch (err: unknown) {
      const message =
        err instanceof z.ZodError
          ? err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
          : err instanceof Error
            ? err.message
            : String(err);
      sendJson(res, 400, { error: message });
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

    mkdirSync(HOME_DIR, { recursive: true });
    writeFileSync(tokenFile, token, { mode: 0o600 });

    return {
      role: "owner",
      port: actualPort,
      server,
      close: () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    };
  }

  for (let attempt = 0; attempt < probeRetries; attempt++) {
    const health = (await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(2_500),
    }).then(
      (r) => r.json(),
      () => null,
    )) as { name?: string } | null;

    if (health?.name === "saer-mcp") {
      return { role: "client", port, close: async () => undefined };
    }
    if (health) {
      return { role: "none", port, close: async () => undefined };
    }
    await new Promise((r) => setTimeout(r, 800));
  }

  return { role: "client", port, close: async () => undefined };
}
