"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Activity,
  BarChart3,
  Bell,
  Bot,
  Briefcase,
  ChevronDown,
  LayoutDashboard,
  LogOut,
  Moon,
  OctagonAlert,
  ShieldAlert,
  ShieldCheck,
  Sun,
  UserCog,
  Wifi,
  WifiOff,
} from "lucide-react";
import { useApp } from "@/components/providers/AppProvider";

interface NotificationRow {
  id: string;
  category: string;
  severity: string;
  title: string;
  message: string;
  readAt: string | null;
  createdAt: string;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const {
    loading,
    authenticated,
    user,
    accounts,
    activeAccount,
    unreadNotifications,
    activeStrategiesCount,
    riskDisclosure,
    theme,
    wsConnected,
    publicWsStatus,
    setTheme,
    switchAccount,
    emergencyStopAll,
    logout,
    refreshSession,
  } = useApp();

  const [acctMenuOpen, setAcctMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  const [stoppingAll, setStoppingAll] = useState(false);

  useEffect(() => {
    if (!loading && !authenticated) {
      router.replace("/login");
    }
  }, [loading, authenticated, router]);

  const loadNotifications = async () => {
    const res = await fetch("/api/notifications");
    if (res.ok) {
      const data = await res.json();
      setNotifications(data.notifications || []);
    }
  };

  const markAllRead = async () => {
    await fetch("/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markAllRead: true }),
    });
    await loadNotifications();
    await refreshSession();
  };

  if (loading || !authenticated) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-canvas)]">
        <div className="flex flex-col items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center">
            <Activity className="w-5 h-5 text-sky-400 animate-pulse" />
          </div>
          <p className="text-sm text-[var(--text-secondary)]">
            Loading Framaks Trading...
          </p>
        </div>
      </div>
    );
  }

  const navItems = [
    { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
    { href: "/terminal", label: "Terminal", icon: BarChart3 },
    { href: "/portfolio", label: "Portfolio", icon: Briefcase },
    { href: "/automation", label: "Automation", icon: Bot },
    { href: "/accounts", label: "Accounts", icon: UserCog },
    ...(user?.role === "ADMIN" || user?.role === "SUPER_ADMIN"
      ? [{ href: "/admin", label: "Admin", icon: ShieldCheck }]
      : []),
  ];

  const isReal = activeAccount?.accountType === "REAL";

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Real-Money Warning Banner when REAL account is active */}
      {isReal && (
        <div className="bg-amber-500/15 border-b border-amber-500/30 px-4 py-1.5 text-xs flex items-center justify-center gap-2 text-amber-300">
          <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-amber-400" />
          <span>
            <strong>REAL ACCOUNT ACTIVE ({activeAccount.derivAccountId}):</strong>{" "}
            Trades executed in this mode settle against real funds on your authorized Deriv account.
          </span>
        </div>
      )}

      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 h-14 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] px-3 lg:px-5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link href="/dashboard" className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-sky-600 flex items-center justify-center font-bold text-white text-sm tracking-tight">
              FT
            </div>
            <div className="hidden sm:block leading-tight">
              <div className="font-semibold text-sm tracking-tight">
                Framaks Trading
              </div>
              <div className="text-[10px] text-[var(--text-muted)] tracking-wide">
                trading.framaks.online
              </div>
            </div>
          </Link>

          {/* Desktop Horizontal Nav */}
          <nav className="hidden md:flex items-center gap-1 ml-4" aria-label="Primary navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                    active
                      ? "bg-sky-500/15 text-sky-400"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Right Controls: Connection Status, Emergency Stop, Account Switcher, Notifications, Theme */}
        <div className="flex items-center gap-2">
          {/* WebSocket Live Indicator */}
          <div
            className="hidden lg:flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px]"
            title={`Relay: ${wsConnected ? "Connected" : "Reconnecting"} | Deriv Feed: ${publicWsStatus}`}
          >
            {wsConnected && publicWsStatus === "CONNECTED" ? (
              <Wifi className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <WifiOff className="w-3.5 h-3.5 text-amber-400" />
            )}
            <span className="text-[var(--text-secondary)]">
              {wsConnected ? "Live" : "Syncing"}
            </span>
          </div>

          {/* Emergency Stop All Bots */}
          {activeStrategiesCount > 0 && (
            <button
              onClick={async () => {
                setStoppingAll(true);
                await emergencyStopAll();
                setStoppingAll(false);
              }}
              disabled={stoppingAll}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-red-600 hover:bg-red-500 text-white text-xs font-semibold transition-colors"
              title="Immediately halt all running automated strategies"
            >
              <OctagonAlert className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">STOP ALL ({activeStrategiesCount})</span>
            </button>
          )}

          {/* Demo / Real Account Switcher */}
          <div className="relative">
            {activeAccount ? (
              <button
                id="account-switcher-btn"
                onClick={() => setAcctMenuOpen((o) => !o)}
                className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs transition-colors ${
                  isReal
                    ? "bg-amber-500/10 border-amber-500/40 hover:bg-amber-500/15"
                    : "bg-emerald-500/10 border-emerald-500/35 hover:bg-emerald-500/15"
                }`}
              >
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold tracking-wider ${
                    isReal
                      ? "bg-amber-500 text-slate-950"
                      : "bg-emerald-500 text-slate-950"
                  }`}
                >
                  {activeAccount.accountType}
                </span>
                <span className="font-mono-num font-semibold">
                  {activeAccount.balance.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}{" "}
                  {activeAccount.currency}
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              </button>
            ) : (
              <Link
                href="/accounts"
                className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium"
              >
                Connect Deriv
              </Link>
            )}

            {acctMenuOpen && activeAccount && (
              <div className="absolute right-0 mt-2 w-72 surface-card shadow-2xl p-2 z-50">
                <div className="px-2 py-1.5 text-[11px] font-medium text-[var(--text-muted)] uppercase tracking-wider">
                  Connected Deriv Accounts (Isolated)
                </div>
                <div className="space-y-1">
                  {accounts.map((acc) => {
                    const selected = acc.derivAccountId === activeAccount.derivAccountId;
                    return (
                      <button
                        key={acc.derivAccountId}
                        onClick={async () => {
                          setAcctMenuOpen(false);
                          if (!selected) await switchAccount(acc.derivAccountId);
                        }}
                        className={`w-full flex items-center justify-between px-2.5 py-2 rounded-md text-left text-xs transition-colors ${
                          selected
                            ? "bg-[var(--bg-hover)] border border-[var(--border-strong)]"
                            : "hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                acc.accountType === "REAL"
                                  ? "bg-amber-500/20 text-amber-400"
                                  : "bg-emerald-500/20 text-emerald-400"
                              }`}
                            >
                              {acc.accountType}
                            </span>
                            <span className="font-mono-num font-medium">
                              {acc.derivAccountId}
                            </span>
                          </div>
                          <p className="text-[10px] text-[var(--text-muted)] mt-0.5">
                            {acc.accountType === "REAL"
                              ? "Live real-money trading"
                              : "Virtual test funds"}
                          </p>
                        </div>
                        <div className="text-right font-mono-num font-semibold">
                          {acc.balance.toFixed(2)} {acc.currency}
                        </div>
                      </button>
                    );
                  })}
                </div>
                <div className="border-t border-[var(--border-subtle)] mt-2 pt-2 flex justify-between items-center px-2">
                  <Link
                    href="/accounts"
                    onClick={() => setAcctMenuOpen(false)}
                    className="text-xs text-sky-400 hover:underline"
                  >
                    Manage Deriv Accounts →
                  </Link>
                </div>
              </div>
            )}
          </div>

          {/* Notifications Bell */}
          <div className="relative">
            <button
              onClick={async () => {
                const next = !notifOpen;
                setNotifOpen(next);
                if (next) await loadNotifications();
              }}
              className="relative p-2 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              aria-label="Notifications"
            >
              <Bell className="w-4 h-4" />
              {unreadNotifications > 0 && (
                <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 rounded-full bg-sky-500 text-white text-[10px] font-bold flex items-center justify-center">
                  {unreadNotifications > 9 ? "9+" : unreadNotifications}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 mt-2 w-80 sm:w-96 surface-card shadow-2xl z-50 overflow-hidden">
                <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-[var(--border-subtle)]">
                  <span className="text-xs font-semibold">Notifications</span>
                  <button
                    onClick={markAllRead}
                    className="text-[11px] text-sky-400 hover:underline"
                  >
                    Mark all read
                  </button>
                </div>
                <div className="max-h-80 overflow-y-auto divide-y divide-[var(--border-subtle)]">
                  {notifications.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[var(--text-muted)]">
                      No notifications yet.
                    </div>
                  ) : (
                    notifications.map((n) => (
                      <div
                        key={n.id}
                        className={`p-3 text-xs ${!n.readAt ? "bg-sky-500/5" : ""}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">{n.title}</span>
                          <span className="text-[10px] text-[var(--text-muted)]">
                            {new Date(n.createdAt).toLocaleTimeString()}
                          </span>
                        </div>
                        <p className="text-[var(--text-secondary)] mt-1 leading-relaxed">
                          {n.message}
                        </p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Theme Toggle */}
          <button
            onClick={() => setTheme(theme === "DARK" ? "LIGHT" : "DARK")}
            className="p-2 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            aria-label="Toggle dark/light theme"
            title="Toggle theme"
          >
            {theme === "DARK" ? (
              <Sun className="w-4 h-4" />
            ) : (
              <Moon className="w-4 h-4" />
            )}
          </button>

          {/* Logout */}
          <button
            onClick={logout}
            className="p-2 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-red-400"
            aria-label="Sign out"
            title="Sign out"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-[1640px] mx-auto px-3 sm:px-5 py-4 pb-20 md:pb-6">
        {children}
      </main>

      {/* Mobile Bottom Navigation */}
      <nav
        className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-[var(--bg-surface)] border-t border-[var(--border-subtle)] grid grid-cols-5 py-1.5"
        aria-label="Mobile navigation"
      >
        {navItems.slice(0, 5).map((item) => {
          const Icon = item.icon;
          const active = pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex flex-col items-center gap-0.5 py-1 text-[10px] font-medium ${
                active ? "text-sky-400" : "text-[var(--text-muted)]"
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>

      {/* Independent Third-Party Risk Disclosure Footer */}
      <footer className="hidden md:block border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3 text-[11px] text-[var(--text-muted)]">
        <div className="max-w-[1640px] mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
          <p className="max-w-4xl leading-relaxed">{riskDisclosure}</p>
          <span className="shrink-0 font-mono-num">
            Framaks Trading · Independent Third-Party Platform
          </span>
        </div>
      </footer>
    </div>
  );
}
