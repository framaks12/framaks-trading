import WebSocket from "ws";
import { EventEmitter } from "events";
import { WsConnectionStatus } from "./types";

interface PendingRequest {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class DerivWsClient extends EventEmitter {
  private urlProvider: () => Promise<string>;
  private ws: WebSocket | null = null;
  private status: WsConnectionStatus = "DISCONNECTED";
  private reqCounter = 1;
  private pending = new Map<number, PendingRequest>();
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private closedManually = false;
  private connectPromise: Promise<void> | null = null;
  public lastPingMs: number | null = null;
  public lastMessageAt: number | null = null;
  public lastError: string | null = null;
  private readonly label: string;

  constructor(label: string, urlProvider: () => Promise<string>) {
    super();
    this.label = label;
    this.urlProvider = urlProvider;
    this.setMaxListeners(100);
  }

  getStatus(): WsConnectionStatus {
    return this.status;
  }

  private setStatus(next: WsConnectionStatus) {
    if (this.status !== next) {
      this.status = next;
      this.emit("status", next);
    }
  }

  async ensureConnected(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }
    this.closedManually = false;
    this.connectPromise = this.connectInternal().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private async connectInternal(): Promise<void> {
    this.setStatus(this.reconnectAttempts > 0 ? "RECONNECTING" : "CONNECTING");
    let url: string;
    try {
      url = await this.urlProvider();
    } catch (err) {
      this.lastError = (err as Error).message;
      this.setStatus("ERROR");
      throw err;
    }

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      let settled = false;

      const openTimeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.terminate();
          } catch {}
          const err = new Error(`WebSocket connect timeout (${this.label})`);
          this.lastError = err.message;
          this.setStatus("ERROR");
          reject(err);
        }
      }, 15000);

      ws.on("open", () => {
        clearTimeout(openTimeout);
        this.reconnectAttempts = 0;
        this.lastError = null;
        this.setStatus("CONNECTED");
        this.startPingLoop();
        if (!settled) {
          settled = true;
          resolve();
        }
        this.emit("connected");
      });

      ws.on("message", (raw: WebSocket.RawData) => {
        this.lastMessageAt = Date.now();
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(raw.toString("utf8"));
        } catch {
          return;
        }

        const reqId = typeof data.req_id === "number" ? data.req_id : null;
        if (reqId !== null && this.pending.has(reqId)) {
          const entry = this.pending.get(reqId)!;
          clearTimeout(entry.timer);
          this.pending.delete(reqId);
          if (data.error) {
            const errObj = data.error as { message?: string; code?: string };
            const err = new Error(errObj.message || "Deriv WebSocket error");
            (err as Error & { code?: string }).code = errObj.code;
            entry.reject(err);
          } else {
            entry.resolve(data);
          }
        }

        const msgType = data.msg_type as string | undefined;
        if (msgType) {
          this.emit(msgType, data);
        }
        this.emit("message", data);
      });

      ws.on("error", (err) => {
        this.lastError = err.message;
        if (!settled) {
          clearTimeout(openTimeout);
          settled = true;
          this.setStatus("ERROR");
          reject(err);
        }
      });

      ws.on("close", () => {
        clearTimeout(openTimeout);
        this.stopPingLoop();
        for (const [id, entry] of this.pending.entries()) {
          clearTimeout(entry.timer);
          entry.reject(new Error("WebSocket closed before response received"));
          this.pending.delete(id);
        }
        if (this.closedManually) {
          this.setStatus("DISCONNECTED");
          return;
        }
        this.setStatus("RECONNECTING");
        this.scheduleReconnect();
      });
    });
  }

  private startPingLoop() {
    this.stopPingLoop();
    this.pingTimer = setInterval(async () => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const start = Date.now();
      try {
        await this.request({ ping: 1 }, 8000);
        this.lastPingMs = Date.now() - start;
      } catch {
        // Ping failure will be handled by socket close/reconnect
      }
    }, 25000);
  }

  private stopPingLoop() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private scheduleReconnect() {
    if (this.closedManually || this.reconnectTimer) return;
    this.reconnectAttempts += 1;
    const delayMs = Math.min(30000, 1000 * Math.pow(2, Math.min(this.reconnectAttempts - 1, 5)));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.ensureConnected().catch(() => {
        if (!this.closedManually) {
          this.scheduleReconnect();
        }
      });
    }, delayMs);
  }

  async request<T = Record<string, unknown>>(
    payload: Record<string, unknown>,
    timeoutMs = 15000
  ): Promise<T> {
    await this.ensureConnected();
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("Deriv WebSocket is not connected");
    }

    const reqId = this.reqCounter++;
    const outbound = { ...payload, req_id: reqId };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error(`Deriv WebSocket request timed out (${Object.keys(payload)[0]})`));
      }, timeoutMs);

      this.pending.set(reqId, {
        resolve: (data) => resolve(data as T),
        reject,
        timer,
      });

      this.ws!.send(JSON.stringify(outbound), (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(reqId);
          reject(err);
        }
      });
    });
  }

  close() {
    this.closedManually = true;
    this.stopPingLoop();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    this.setStatus("DISCONNECTED");
  }
}
