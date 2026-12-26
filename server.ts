import fs from "fs";
if (fs.existsSync(".env") && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(".env");
}
import http from "http";
import next from "next";
import { parse as parseUrl } from "url";
import { WebSocketServer, WebSocket } from "ws";
import { derivManager } from "./src/lib/deriv/manager";
import { automationEngine } from "./src/lib/automation/engine";
import { resolveUserByRawSessionToken, SESSION_COOKIE_NAME } from "./src/lib/session-core";
import { DerivTick } from "./src/lib/deriv/types";

const dev = process.env.NODE_ENV !== "production";
const hostname = process.env.HOST || "0.0.0.0";
const port = Number(process.env.PORT || 3000);

interface ClientMeta {
  ws: WebSocket;
  userId: string | null;
  subscribedSymbols: Set<string>;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    map[key] = val;
  }
  return map;
}

async function bootstrap() {
  const app = next({ dev, hostname, port });
  const handle = app.getRequestHandler();
  await app.prepare();

  const server = http.createServer((req, res) => {
    const parsedUrl = parseUrl(req.url || "/", true);
    handle(req, res, parsedUrl);
  });

  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set<ClientMeta>();

  const broadcastTick = (tick: DerivTick) => {
    const payload = JSON.stringify({ type: "tick", payload: tick });
    for (const client of clients) {
      if (
        client.ws.readyState === WebSocket.OPEN &&
        client.subscribedSymbols.has(tick.symbol)
      ) {
        client.ws.send(payload);
      }
    }
  };

  const broadcastUserEvent = (evt: {
    userId: string;
    type: string;
    payload: unknown;
  }) => {
    const payload = JSON.stringify({ type: evt.type, payload: evt.payload });
    for (const client of clients) {
      if (
        client.ws.readyState === WebSocket.OPEN &&
        client.userId === evt.userId
      ) {
        client.ws.send(payload);
      }
    }
  };

  const broadcastPublicStatus = (status: string) => {
    const payload = JSON.stringify({
      type: "public_ws_status",
      payload: { status },
    });
    for (const client of clients) {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(payload);
      }
    }
  };

  derivManager.on("tick", broadcastTick);
  derivManager.on("userEvent", broadcastUserEvent);
  derivManager.on("publicStatus", broadcastPublicStatus);

  server.on("upgrade", async (req, socket, head) => {
    const parsed = parseUrl(req.url || "/", true);
    if (parsed.pathname !== "/ws/stream") {
      // Allow Next.js HMR websocket in dev mode
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    let userId: string | null = null;
    if (rawToken) {
      try {
        const user = await resolveUserByRawSessionToken(rawToken);
        if (user) userId = user.id;
      } catch {}
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req, userId);
    });
  });

  wss.on(
    "connection",
    (ws: WebSocket, _req: http.IncomingMessage, userId: string | null) => {
      const meta: ClientMeta = {
        ws,
        userId,
        subscribedSymbols: new Set<string>(),
      };
      clients.add(meta);

      ws.send(
        JSON.stringify({
          type: "connected",
          payload: {
            authenticated: Boolean(userId),
            health: derivManager.getHealthSnapshot(),
          },
        })
      );

      ws.on("message", async (raw) => {
        let msg: { action?: string; symbol?: string; symbols?: string[]; derivAccountId?: string };
        try {
          msg = JSON.parse(raw.toString("utf8"));
        } catch {
          return;
        }

        if (msg.action === "subscribe_ticks" && msg.symbol) {
          const sym = String(msg.symbol).trim();
          if (!sym || meta.subscribedSymbols.has(sym)) return;
          if (meta.subscribedSymbols.size >= 25) return; // cap per client
          meta.subscribedSymbols.add(sym);
          try {
            const latest = await derivManager.subscribeTick(sym);
            if (latest && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "tick", payload: latest }));
            }
          } catch (err) {
            meta.subscribedSymbols.delete(sym);
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: "error",
                  payload: { message: (err as Error).message },
                })
              );
            }
          }
        } else if (msg.action === "unsubscribe_ticks" && msg.symbol) {
          const sym = String(msg.symbol).trim();
          if (meta.subscribedSymbols.delete(sym)) {
            derivManager.unsubscribeTick(sym).catch(() => {});
          }
        } else if (msg.action === "attach_account" && meta.userId && msg.derivAccountId) {
          try {
            await derivManager.getAccountSession(meta.userId, String(msg.derivAccountId));
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: "account_ws_status",
                  payload: { derivAccountId: msg.derivAccountId, status: "CONNECTED" },
                })
              );
            }
          } catch (err) {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: "account_ws_status",
                  payload: {
                    derivAccountId: msg.derivAccountId,
                    status: "ERROR",
                    error: (err as Error).message,
                  },
                })
              );
            }
          }
        } else if (msg.action === "ping") {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "pong", payload: { ts: Date.now() } }));
          }
        }
      });

      ws.on("close", () => {
        for (const sym of meta.subscribedSymbols) {
          derivManager.unsubscribeTick(sym).catch(() => {});
        }
        meta.subscribedSymbols.clear();
        clients.delete(meta);
      });
    }
  );

  automationEngine.start();

  server.listen(port, hostname, () => {
    console.log(
      `> Framaks Trading ready on http://${hostname}:${port} (${dev ? "development" : "production"})`
    );
  });

  const shutdown = () => {
    console.log("Shutting down Framaks Trading...");
    automationEngine.stop();
    wss.close();
    server.close(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

bootstrap().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
