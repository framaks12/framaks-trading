"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { DerivOpenContract, DerivTick } from "@/lib/deriv/types";

export interface SessionUser {
  id: string;
  email: string;
  role: "USER" | "ADMIN" | "SUPER_ADMIN";
  status: string;
  emailVerifiedAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  profile: {
    fullName: string;
    phone: string | null;
    country: string | null;
    timezone: string;
    bio: string | null;
  } | null;
  preferences: {
    theme: "DARK" | "LIGHT";
    defaultSymbol: string;
    defaultTimeframe: number;
    defaultStake: number;
    confirmRealTrades: boolean;
    confirmDemoTrades: boolean;
    emailNotifications: boolean;
    soundAlerts: boolean;
  } | null;
}

export interface DerivAccountSummary {
  id: string;
  derivAccountId: string;
  accountType: "DEMO" | "REAL";
  currency: string;
  balance: number;
  status: string;
  group?: string | null;
  isActive?: boolean;
  lastSyncedAt?: string | null;
}

export interface ToastItem {
  id: string;
  title: string;
  message: string;
  severity: "INFO" | "SUCCESS" | "WARNING" | "ERROR";
}

interface AppContextValue {
  loading: boolean;
  authenticated: boolean;
  user: SessionUser | null;
  accounts: DerivAccountSummary[];
  activeAccount: DerivAccountSummary | null;
  oauthConfigured: boolean;
  unreadNotifications: number;
  activeStrategiesCount: number;
  announcements: { id: string; title: string; body: string; severity: string }[];
  riskDisclosure: string;
  theme: "DARK" | "LIGHT";
  wsConnected: boolean;
  publicWsStatus: string;
  accountWsStatus: string;
  ticks: Record<string, DerivTick & { prevQuote?: number }>;
  liveOpenContracts: Record<number, DerivOpenContract>;
  toasts: ToastItem[];
  pushToast: (toast: Omit<ToastItem, "id">) => void;
  dismissToast: (id: string) => void;
  setTheme: (next: "DARK" | "LIGHT") => void;
  refreshSession: () => Promise<void>;
  switchAccount: (derivAccountId: string) => Promise<void>;
  subscribeSymbol: (symbol: string) => void;
  unsubscribeSymbol: (symbol: string) => void;
  emergencyStopAll: () => Promise<{ stoppedCount: number; message: string }>;
  logout: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [accounts, setAccounts] = useState<DerivAccountSummary[]>([]);
  const [activeAccount, setActiveAccount] = useState<DerivAccountSummary | null>(null);
  const [oauthConfigured, setOauthConfigured] = useState(false);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [activeStrategiesCount, setActiveStrategiesCount] = useState(0);
  const [announcements, setAnnouncements] = useState<
    { id: string; title: string; body: string; severity: string }[]
  >([]);
  const [riskDisclosure, setRiskDisclosure] = useState(
    "Framaks Trading (trading.framaks.online) is an independent third-party platform powered by the official Deriv API. Derivatives trading involves substantial risk of loss."
  );
  const [theme, setThemeState] = useState<"DARK" | "LIGHT">("DARK");
  const [wsConnected, setWsConnected] = useState(false);
  const [publicWsStatus, setPublicWsStatus] = useState("CONNECTING");
  const [accountWsStatus, setAccountWsStatus] = useState("DISCONNECTED");
  const [ticks, setTicks] = useState<
    Record<string, DerivTick & { prevQuote?: number }>
  >({});
  const [liveOpenContracts, setLiveOpenContracts] = useState<
    Record<number, DerivOpenContract>
  >({});
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const desiredSymbolsRef = useRef<Set<string>>(new Set());
  const activeAccountRef = useRef<DerivAccountSummary | null>(null);

  useEffect(() => {
    activeAccountRef.current = activeAccount;
  }, [activeAccount]);

  const pushToast = useCallback((toast: Omit<ToastItem, "id">) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [{ id, ...toast }, ...prev].slice(0, 5));
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 6000);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const applyTheme = useCallback((next: "DARK" | "LIGHT") => {
    setThemeState(next);
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute(
        "data-theme",
        next === "LIGHT" ? "light" : "dark"
      );
      localStorage.setItem("framaks_theme", next);
    }
  }, []);

  useEffect(() => {
    const saved =
      typeof window !== "undefined"
        ? (localStorage.getItem("framaks_theme") as "DARK" | "LIGHT" | null)
        : null;
    if (saved === "LIGHT" || saved === "DARK") {
      applyTheme(saved);
    }
  }, [applyTheme]);

  const setTheme = useCallback(
    (next: "DARK" | "LIGHT") => {
      applyTheme(next);
      if (authenticated) {
        fetch("/api/user/profile", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "update_preferences", theme: next }),
        }).catch(() => {});
      }
    },
    [applyTheme, authenticated]
  );

  const refreshSession = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/me", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      setAuthenticated(Boolean(data.authenticated));
      setUser(data.user || null);
      if (data.authenticated) {
        setAccounts(data.deriv?.accounts || []);
        setActiveAccount(data.deriv?.activeAccount || null);
        setOauthConfigured(Boolean(data.deriv?.oauthConfigured));
        setUnreadNotifications(Number(data.unreadNotifications || 0));
        setActiveStrategiesCount(Number(data.activeStrategiesCount || 0));
        setAnnouncements(data.announcements || []);
        if (data.riskDisclosure) setRiskDisclosure(data.riskDisclosure);
        if (data.health?.publicWsStatus) {
          setPublicWsStatus(data.health.publicWsStatus);
        }
        if (data.user?.preferences?.theme) {
          applyTheme(data.user.preferences.theme);
        }
      } else {
        setAccounts([]);
        setActiveAccount(null);
      }
    } finally {
      setLoading(false);
    }
  }, [applyTheme]);

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  // Persistent real-time browser WebSocket to /ws/stream
  useEffect(() => {
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed || typeof window === "undefined") return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/stream`);
      wsRef.current = ws;

      ws.onopen = () => {
        setWsConnected(true);
        for (const sym of desiredSymbolsRef.current) {
          ws.send(JSON.stringify({ action: "subscribe_ticks", symbol: sym }));
        }
        if (activeAccountRef.current?.derivAccountId) {
          ws.send(
            JSON.stringify({
              action: "attach_account",
              derivAccountId: activeAccountRef.current.derivAccountId,
            })
          );
        }
      };

      ws.onmessage = (evt) => {
        let msg: { type?: string; payload?: Record<string, unknown> };
        try {
          msg = JSON.parse(evt.data);
        } catch {
          return;
        }
        if (msg.type === "connected" && msg.payload?.health) {
          const h = msg.payload.health as { publicWsStatus?: string };
          if (h.publicWsStatus) setPublicWsStatus(h.publicWsStatus);
        } else if (msg.type === "public_ws_status" && msg.payload?.status) {
          setPublicWsStatus(String(msg.payload.status));
        } else if (msg.type === "account_ws_status" && msg.payload?.status) {
          setAccountWsStatus(String(msg.payload.status));
        } else if (msg.type === "tick" && msg.payload) {
          const tick = msg.payload as unknown as DerivTick;
          setTicks((prev) => {
            const old = prev[tick.symbol];
            return {
              ...prev,
              [tick.symbol]: {
                ...tick,
                prevQuote: old ? old.quote : tick.quote,
              },
            };
          });
        } else if (msg.type === "balance" && msg.payload) {
          const b = msg.payload as {
            derivAccountId: string;
            balance: number;
            currency: string;
          };
          setAccounts((prev) =>
            prev.map((a) =>
              a.derivAccountId === b.derivAccountId
                ? { ...a, balance: b.balance, currency: b.currency }
                : a
            )
          );
          setActiveAccount((prev) =>
            prev && prev.derivAccountId === b.derivAccountId
              ? { ...prev, balance: b.balance, currency: b.currency }
              : prev
          );
        } else if (msg.type === "proposal_open_contract" && msg.payload) {
          const c = (msg.payload as { contract?: DerivOpenContract }).contract;
          if (c && c.contract_id) {
            setLiveOpenContracts((prev) => ({ ...prev, [c.contract_id]: c }));
            if (c.is_sold === 1 || c.is_expired === 1 || c.status === "won" || c.status === "lost") {
              const p = Number(c.profit || 0);
              pushToast({
                title: `Contract #${c.contract_id} Settled`,
                message: `${c.underlying_symbol || c.underlying || ""} ${c.contract_type}: ${p >= 0 ? "+" : ""}${p.toFixed(2)} ${c.currency}`,
                severity: p >= 0 ? "SUCCESS" : "WARNING",
              });
              setUnreadNotifications((n) => n + 1);
            }
          }
        } else if (msg.type === "price_alert_triggered" && msg.payload) {
          const p = msg.payload as {
            symbol: string;
            quote: number;
            condition: string;
            target: number;
          };
          pushToast({
            title: `Price Alert: ${p.symbol}`,
            message: `Reached ${p.quote} (${p.condition} ${p.target})`,
            severity: "WARNING",
          });
          setUnreadNotifications((n) => n + 1);
        } else if (msg.type === "automation_stopped") {
          setActiveStrategiesCount(0);
          pushToast({
            title: "Automation Halted",
            message: "Automated trading strategy stopped.",
            severity: "WARNING",
          });
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!closed) {
          reconnectTimer = setTimeout(connect, 2500);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [pushToast]);

  // Automatic HTTP live-tick fallback if a hosting proxy blocks WebSocket upgrades
  useEffect(() => {
    if (wsConnected) return;
    const poll = async () => {
      const syms = Array.from(desiredSymbolsRef.current);
      if (syms.length === 0) return;
      try {
        const res = await fetch(
          `/api/deriv/ticks?symbols=${encodeURIComponent(syms.join(","))}`,
          { cache: "no-store" }
        );
        if (!res.ok) return;
        const data = await res.json();
        if (data.health?.publicWsStatus) {
          setPublicWsStatus(data.health.publicWsStatus);
        }
        if (data.ticks && typeof data.ticks === "object") {
          setTicks((prev) => {
            const next = { ...prev };
            for (const [sym, tick] of Object.entries(
              data.ticks as Record<string, DerivTick>
            )) {
              const old = prev[sym];
              next[sym] = {
                ...tick,
                prevQuote: old ? old.quote : tick.quote,
              };
            }
            return next;
          });
        }
      } catch {}
    };
    const timer = setInterval(poll, 2000);
    return () => clearInterval(timer);
  }, [wsConnected]);

  // Attach authenticated WS stream when active account changes
  useEffect(() => {
    if (
      activeAccount?.derivAccountId &&
      wsRef.current &&
      wsRef.current.readyState === WebSocket.OPEN
    ) {
      wsRef.current.send(
        JSON.stringify({
          action: "attach_account",
          derivAccountId: activeAccount.derivAccountId,
        })
      );
    }
  }, [activeAccount?.derivAccountId]);

  const subscribeSymbol = useCallback((symbol: string) => {
    desiredSymbolsRef.current.add(symbol);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ action: "subscribe_ticks", symbol }));
    }
  }, []);

  const unsubscribeSymbol = useCallback((symbol: string) => {
    desiredSymbolsRef.current.delete(symbol);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({ action: "unsubscribe_ticks", symbol })
      );
    }
  }, []);

  const switchAccount = useCallback(
    async (derivAccountId: string) => {
      const res = await fetch("/api/deriv/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "switch", derivAccountId }),
      });
      const data = await res.json();
      if (!res.ok) {
        pushToast({
          title: "Account Switch Failed",
          message: data.error || "Unable to switch Deriv account",
          severity: "ERROR",
        });
        return;
      }
      setLiveOpenContracts({});
      await refreshSession();
      pushToast({
        title: `Switched to ${data.activeAccount.accountType} Account`,
        message: `${data.activeAccount.derivAccountId} (${data.activeAccount.balance.toFixed(2)} ${data.activeAccount.currency})`,
        severity: data.activeAccount.accountType === "REAL" ? "WARNING" : "SUCCESS",
      });
    },
    [pushToast, refreshSession]
  );

  const emergencyStopAll = useCallback(async () => {
    const res = await fetch("/api/strategies/emergency-stop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const data = await res.json();
    setActiveStrategiesCount(0);
    pushToast({
      title: "EMERGENCY STOP EXECUTED",
      message: data.message || "All automated strategies halted.",
      severity: "WARNING",
    });
    return { stoppedCount: data.stoppedCount || 0, message: data.message || "" };
  }, [pushToast]);

  const logout = useCallback(async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    setAuthenticated(false);
    setUser(null);
    setAccounts([]);
    setActiveAccount(null);
    setLiveOpenContracts({});
    window.location.href = "/login";
  }, []);

  return (
    <AppContext.Provider
      value={{
        loading,
        authenticated,
        user,
        accounts,
        activeAccount,
        oauthConfigured,
        unreadNotifications,
        activeStrategiesCount,
        announcements,
        riskDisclosure,
        theme,
        wsConnected,
        publicWsStatus,
        accountWsStatus,
        ticks,
        liveOpenContracts,
        toasts,
        pushToast,
        dismissToast,
        setTheme,
        refreshSession,
        switchAccount,
        subscribeSymbol,
        unsubscribeSymbol,
        emergencyStopAll,
        logout,
      }}
    >
      {children}
      {/* Live Toast Stack */}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none px-3 sm:px-0">
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className={`pointer-events-auto surface-card p-3.5 shadow-xl border-l-4 ${
              t.severity === "SUCCESS"
                ? "border-l-emerald-500"
                : t.severity === "ERROR"
                ? "border-l-red-500"
                : t.severity === "WARNING"
                ? "border-l-amber-500"
                : "border-l-sky-500"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs font-semibold tracking-tight">{t.title}</p>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  {t.message}
                </p>
              </div>
              <button
                onClick={() => dismissToast(t.id)}
                className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                aria-label="Dismiss notification"
              >
                ×
              </button>
            </div>
          </div>
        ))}
      </div>
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used within AppProvider");
  return ctx;
}
