"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Megaphone,
  RefreshCw,
  ShieldCheck,
  Users,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useApp } from "@/components/providers/AppProvider";

interface AdminPayload {
  analytics: {
    totalUsers: number;
    activeUsers: number;
    suspendedUsers: number;
    connectedDerivProfiles: number;
    demoTradesCount: number;
    realTradesCount: number;
    activeStrategiesCount: number;
    openTicketsCount: number;
  };
  health: {
    database: string;
    uptimeSec: number;
    memoryMb: number;
    deriv: {
      publicWsStatus: string;
      publicWsLatencyMs: number | null;
      activePublicTickSubscriptions: number;
      activeAccountSessions: number;
      cachedSymbolsCount: number;
    };
  };
  users: {
    id: string;
    email: string;
    role: string;
    status: string;
    lastLoginAt: string | null;
    createdAt: string;
    profile: { fullName: string; country: string | null } | null;
    _count: { derivAccounts: number; contracts: number; strategies: number };
  }[];
  auditLogs: {
    id: string;
    action: string;
    resource: string;
    actorRole: string | null;
    ipAddress: string | null;
    createdAt: string;
    user: { email: string } | null;
  }[];
  securityEvents: {
    id: string;
    email: string;
    ipAddress: string | null;
    reason: string | null;
    createdAt: string;
  }[];
  tickets: {
    id: string;
    subject: string;
    message: string;
    status: string;
    priority: string;
    adminReply: string | null;
    user: { email: string };
    createdAt: string;
  }[];
  announcements: {
    id: string;
    title: string;
    body: string;
    severity: string;
    isActive: boolean;
    publishedAt: string;
  }[];
  settings: { key: string; valueJson: Record<string, unknown>; description: string | null }[];
}

export default function AdminPage() {
  const { user, pushToast } = useApp();
  const [data, setData] = useState<AdminPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"users" | "tickets" | "announcements" | "logs" | "settings">("users");

  // New announcement state
  const [annTitle, setAnnTitle] = useState("");
  const [annBody, setAnnBody] = useState("");
  const [replyMap, setReplyMap] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/overview", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) setError(json.error || "Access denied");
      else setData(json);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const sendAdminAction = async (payload: Record<string, unknown>, successMsg: string) => {
    const res = await fetch("/api/admin/overview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const out = await res.json();
    if (!res.ok) {
      pushToast({ title: "Action Failed", message: out.error, severity: "ERROR" });
    } else {
      pushToast({ title: "Updated", message: successMsg, severity: "SUCCESS" });
      await load();
    }
  };

  if (user && user.role !== "ADMIN" && user.role !== "SUPER_ADMIN") {
    return (
      <AppShell>
        <div className="surface-card p-8 text-center space-y-2">
          <AlertTriangle className="w-8 h-8 text-amber-400 mx-auto" />
          <h1 className="text-base font-bold">Administrator Access Required</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Your role ({user.role}) does not have permission to access platform administration.
          </p>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-sky-400" />
              <h1 className="text-xl font-bold tracking-tight">Administrator Dashboard</h1>
            </div>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Role-based operations, system health, API connectivity, audit logs, and support. User Deriv tokens and trading accounts remain strictly isolated.
            </p>
          </div>
          <button
            onClick={load}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh Telemetry
          </button>
        </div>

        {error && (
          <div role="alert" className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-red-400 text-xs">
            {error}
          </div>
        )}

        {data && (
          <>
            {/* Aggregate Analytics & System Health */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="surface-card p-4">
                <div className="text-xs text-[var(--text-muted)] flex items-center justify-between">
                  <span>Registered Users</span>
                  <Users className="w-4 h-4 text-sky-400" />
                </div>
                <div className="mt-1.5 text-2xl font-bold font-mono-num">
                  {data.analytics.totalUsers}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] mt-1">
                  {data.analytics.activeUsers} active · {data.analytics.suspendedUsers} suspended
                </div>
              </div>

              <div className="surface-card p-4">
                <div className="text-xs text-[var(--text-muted)] flex items-center justify-between">
                  <span>Deriv API Connectivity</span>
                  <Activity className="w-4 h-4 text-emerald-400" />
                </div>
                <div className="mt-1.5 text-lg font-bold font-mono-num text-emerald-400">
                  {data.health.deriv.publicWsStatus}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] mt-1 font-mono-num">
                  WS Sessions: {data.health.deriv.activeAccountSessions} · RAM: {data.health.memoryMb}MB
                </div>
              </div>

              <div className="surface-card p-4">
                <div className="text-xs text-[var(--text-muted)]">Platform Trade Volume</div>
                <div className="mt-1.5 text-2xl font-bold font-mono-num">
                  {data.analytics.demoTradesCount + data.analytics.realTradesCount}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] mt-1">
                  Demo: {data.analytics.demoTradesCount} · Real: {data.analytics.realTradesCount}
                </div>
              </div>

              <div className="surface-card p-4">
                <div className="text-xs text-[var(--text-muted)]">Operations Queue</div>
                <div className="mt-1.5 text-2xl font-bold font-mono-num">
                  {data.analytics.openTicketsCount}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] mt-1">
                  Open tickets · {data.analytics.activeStrategiesCount} running bots
                </div>
              </div>
            </div>

            {/* Admin Sections */}
            <div className="surface-card overflow-hidden">
              <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] flex items-center gap-1.5 overflow-x-auto">
                {[
                  { id: "users", label: `Users (${data.users.length})` },
                  { id: "tickets", label: `Support Tickets (${data.tickets.length})` },
                  { id: "announcements", label: `Announcements (${data.announcements.length})` },
                  { id: "logs", label: "Audit & Security Events" },
                  { id: "settings", label: "Platform Settings" },
                ].map((t) => (
                  <button
                    key={t.id}
                    onClick={() => setTab(t.id as typeof tab)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium shrink-0 ${
                      tab === t.id
                        ? "bg-sky-500/15 text-sky-400"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div className="p-4">
                {tab === "users" && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-left text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                          <th className="pb-2">User</th>
                          <th className="pb-2">Role</th>
                          <th className="pb-2">Status</th>
                          <th className="pb-2">Linked Accts / Trades</th>
                          <th className="pb-2 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {data.users.map((u) => (
                          <tr key={u.id}>
                            <td className="py-2.5">
                              <div className="font-semibold">{u.profile?.fullName || u.email}</div>
                              <div className="text-[10px] text-[var(--text-muted)]">{u.email}</div>
                            </td>
                            <td className="py-2.5 font-mono-num">{u.role}</td>
                            <td className="py-2.5">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                  u.status === "ACTIVE"
                                    ? "bg-emerald-500/20 text-emerald-400"
                                    : "bg-red-500/20 text-red-400"
                                }`}
                              >
                                {u.status}
                              </span>
                            </td>
                            <td className="py-2.5 font-mono-num">
                              {u._count.derivAccounts} accts · {u._count.contracts} trades
                            </td>
                            <td className="py-2.5 text-right">
                              {u.role !== "SUPER_ADMIN" && (
                                <button
                                  onClick={() =>
                                    sendAdminAction(
                                      {
                                        action: "update_user",
                                        userId: u.id,
                                        status: u.status === "ACTIVE" ? "SUSPENDED" : "ACTIVE",
                                      },
                                      `User ${u.email} status updated.`
                                    )
                                  }
                                  className="px-2.5 py-1 rounded border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[11px]"
                                >
                                  {u.status === "ACTIVE" ? "Suspend" : "Reactivate"}
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {tab === "tickets" && (
                  <div className="space-y-3">
                    {data.tickets.map((t) => (
                      <div key={t.id} className="surface-elevated p-3.5 space-y-2 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold">
                            [{t.priority}] {t.subject} — {t.user.email}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-400 text-[10px] font-bold">
                            {t.status}
                          </span>
                        </div>
                        <p className="text-[var(--text-secondary)]">{t.message}</p>
                        <div className="flex gap-2 pt-1">
                          <input
                            value={replyMap[t.id] ?? t.adminReply ?? ""}
                            onChange={(e) =>
                              setReplyMap((m) => ({ ...m, [t.id]: e.target.value }))
                            }
                            placeholder="Write administrator response..."
                            className="input-field flex-1 text-xs"
                          />
                          <button
                            onClick={() =>
                              sendAdminAction(
                                {
                                  action: "reply_ticket",
                                  ticketId: t.id,
                                  status: "RESOLVED",
                                  adminReply: replyMap[t.id] || "Resolved by support.",
                                },
                                "Ticket updated and resolved."
                              )
                            }
                            className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
                          >
                            Reply &amp; Resolve
                          </button>
                        </div>
                      </div>
                    ))}
                    {data.tickets.length === 0 && (
                      <p className="text-xs text-[var(--text-muted)] text-center py-6">
                        No support tickets submitted yet.
                      </p>
                    )}
                  </div>
                )}

                {tab === "announcements" && (
                  <div className="space-y-4">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        sendAdminAction(
                          {
                            action: "create_announcement",
                            title: annTitle,
                            body: annBody,
                            severity: "INFO",
                          },
                          "Announcement published."
                        ).then(() => {
                          setAnnTitle("");
                          setAnnBody("");
                        });
                      }}
                      className="surface-elevated p-4 space-y-2.5"
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold">
                        <Megaphone className="w-3.5 h-3.5 text-sky-400" />
                        Publish Platform Announcement
                      </div>
                      <input
                        required
                        value={annTitle}
                        onChange={(e) => setAnnTitle(e.target.value)}
                        placeholder="Announcement title"
                        className="input-field w-full text-xs"
                      />
                      <textarea
                        required
                        rows={2}
                        value={annBody}
                        onChange={(e) => setAnnBody(e.target.value)}
                        placeholder="Announcement details..."
                        className="input-field w-full text-xs"
                      />
                      <button type="submit" className="px-3.5 py-1.5 rounded bg-sky-600 text-white text-xs font-semibold">
                        Publish
                      </button>
                    </form>

                    <div className="space-y-2">
                      {data.announcements.map((a) => (
                        <div key={a.id} className="surface-elevated p-3 flex items-center justify-between gap-3 text-xs">
                          <div>
                            <div className="font-semibold">{a.title}</div>
                            <p className="text-[var(--text-secondary)]">{a.body}</p>
                          </div>
                          <button
                            onClick={() =>
                              sendAdminAction(
                                { action: "toggle_announcement", id: a.id, isActive: !a.isActive },
                                "Announcement visibility updated."
                              )
                            }
                            className="px-2.5 py-1 rounded border border-[var(--border-strong)] shrink-0"
                          >
                            {a.isActive ? "Active (Hide)" : "Hidden (Show)"}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {tab === "logs" && (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div>
                      <h3 className="text-xs font-semibold mb-2">Recent Audit Logs</h3>
                      <div className="space-y-1.5 max-h-80 overflow-y-auto text-[11px]">
                        {data.auditLogs.map((l) => (
                          <div key={l.id} className="surface-elevated p-2 flex items-center justify-between gap-2">
                            <div>
                              <span className="font-mono-num font-semibold text-sky-400">{l.action}</span>{" "}
                              <span className="text-[var(--text-secondary)]">{l.user?.email || "system"}</span>
                            </div>
                            <span className="text-[var(--text-muted)] font-mono-num">
                              {new Date(l.createdAt).toLocaleTimeString()}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div>
                      <h3 className="text-xs font-semibold mb-2">Failed Login / Security Events</h3>
                      <div className="space-y-1.5 max-h-80 overflow-y-auto text-[11px]">
                        {data.securityEvents.map((e) => (
                          <div key={e.id} className="surface-elevated p-2 flex items-center justify-between gap-2">
                            <div>
                              <span className="text-red-400 font-semibold">{e.reason || "auth_failed"}</span>{" "}
                              <span>{e.email}</span> ({e.ipAddress || "local"})
                            </div>
                            <span className="text-[var(--text-muted)] font-mono-num">
                              {new Date(e.createdAt).toLocaleTimeString()}
                            </span>
                          </div>
                        ))}
                        {data.securityEvents.length === 0 && (
                          <p className="text-[var(--text-muted)]">No failed login attempts recorded.</p>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {tab === "settings" && (
                  <div className="space-y-3">
                    {data.settings
                      .filter((s) => typeof s.valueJson?.enabled === "boolean")
                      .map((s) => {
                        const enabled = Boolean(s.valueJson.enabled);
                        return (
                          <div key={s.key} className="surface-elevated p-3.5 flex items-center justify-between gap-4 text-xs">
                            <div>
                              <div className="font-mono-num font-semibold">{s.key}</div>
                              <div className="text-[var(--text-secondary)]">{s.description}</div>
                            </div>
                            <button
                              onClick={() =>
                                sendAdminAction(
                                  {
                                    action: "update_setting",
                                    key: s.key,
                                    valueJson: { ...s.valueJson, enabled: !enabled },
                                  },
                                  `Setting "${s.key}" toggled.`
                                )
                              }
                              className={`px-3 py-1.5 rounded font-semibold ${
                                enabled
                                  ? "bg-emerald-500/20 text-emerald-400"
                                  : "bg-[var(--bg-hover)] text-[var(--text-muted)]"
                              }`}
                            >
                              {enabled ? "ENABLED" : "DISABLED"}
                            </button>
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </AppShell>
  );
}
