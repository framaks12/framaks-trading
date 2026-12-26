"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  CheckCircle2,
  ExternalLink,
  KeyRound,
  LifeBuoy,
  Lock,
  RefreshCw,
  RotateCcw,
  Shield,
  Unplug,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useApp } from "@/components/providers/AppProvider";

interface ProfilePayload {
  sessions: { id: string; ipAddress: string | null; userAgent: string | null; createdAt: string; expiresAt: string }[];
  currentSessionId: string;
  loginActivity: { id: string; ipAddress: string | null; success: boolean; reason: string | null; createdAt: string }[];
  tickets: { id: string; subject: string; status: string; priority: string; adminReply: string | null; createdAt: string }[];
}

function AccountsInner() {
  const searchParams = useSearchParams();
  const {
    user,
    accounts,
    activeAccount,
    oauthConfigured,
    switchAccount,
    refreshSession,
    pushToast,
  } = useApp();

  // PAT Connect form
  const [patToken, setPatToken] = useState("");
  const [patAppId, setPatAppId] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  // Profile & security state
  const [fullName, setFullName] = useState(user?.profile?.fullName || "");
  const [country, setCountry] = useState(user?.profile?.country || "");
  const [phone, setPhone] = useState(user?.profile?.phone || "");
  const [emailNotifications, setEmailNotifications] = useState(
    user?.preferences?.emailNotifications || false
  );
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");

  // Support ticket
  const [ticketSubject, setTicketSubject] = useState("");
  const [ticketMessage, setTicketMessage] = useState("");
  const [ticketPriority, setTicketPriority] = useState<"LOW" | "MEDIUM" | "HIGH">("MEDIUM");

  const [meta, setMeta] = useState<ProfilePayload | null>(null);

  const loadMeta = useCallback(async () => {
    const res = await fetch("/api/user/profile", { cache: "no-store" });
    if (res.ok) setMeta(await res.json());
  }, []);

  useEffect(() => {
    loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    if (user?.profile) {
      setFullName(user.profile.fullName || "");
      setCountry(user.profile.country || "");
      setPhone(user.profile.phone || "");
    }
    if (user?.preferences) {
      setEmailNotifications(Boolean(user.preferences.emailNotifications));
    }
  }, [user]);

  const oauthError = searchParams.get("oauth_error");
  const connectedParam = searchParams.get("connected");

  const handleConnectPat = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnecting(true);
    try {
      const res = await fetch("/api/deriv/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: patToken, appId: patAppId }),
      });
      const data = await res.json();
      if (!res.ok) {
        pushToast({ title: "Connection Failed", message: data.error, severity: "ERROR" });
      } else {
        setPatToken("");
        setPatAppId("");
        await refreshSession();
        pushToast({
          title: "Deriv Connected",
          message: `Verified & linked ${data.accounts.length} Deriv account(s).`,
          severity: "SUCCESS",
        });
      }
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    if (
      !window.confirm(
        "Disconnect your Deriv account? All encrypted API tokens will be wiped and active automated strategies will stop."
      )
    ) {
      return;
    }
    setDisconnecting(true);
    try {
      const res = await fetch("/api/deriv/connect", { method: "DELETE" });
      if (res.ok) {
        await refreshSession();
        pushToast({
          title: "Deriv Disconnected",
          message: "Credentials removed securely.",
          severity: "WARNING",
        });
      }
    } finally {
      setDisconnecting(false);
    }
  };

  const handleResetDemo = async (derivAccountId: string) => {
    const res = await fetch("/api/deriv/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "reset_demo", derivAccountId }),
    });
    const d = await res.json();
    if (!res.ok) {
      pushToast({ title: "Reset Failed", message: d.error, severity: "ERROR" });
    } else {
      await refreshSession();
      pushToast({
        title: "Demo Balance Reset",
        message: `New balance: ${d.balance} ${d.currency}`,
        severity: "SUCCESS",
      });
    }
  };

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    await fetch("/api/user/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "update_profile", fullName, country, phone }),
    });
    await fetch("/api/user/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "update_preferences", emailNotifications }),
    });
    await refreshSession();
    pushToast({ title: "Profile Saved", message: "Account preferences updated.", severity: "SUCCESS" });
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch("/api/user/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "change_password",
        currentPassword,
        newPassword,
      }),
    });
    const d = await res.json();
    if (!res.ok) {
      pushToast({ title: "Password Error", message: d.error, severity: "ERROR" });
    } else {
      setCurrentPassword("");
      setNewPassword("");
      pushToast({ title: "Password Updated", message: d.message, severity: "SUCCESS" });
    }
  };

  const submitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch("/api/support", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subject: ticketSubject,
        message: ticketMessage,
        priority: ticketPriority,
      }),
    });
    if (res.ok) {
      setTicketSubject("");
      setTicketMessage("");
      await loadMeta();
      pushToast({ title: "Support Request Sent", message: "Our team has received your ticket.", severity: "SUCCESS" });
    }
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Deriv Connection &amp; Account Settings</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Authorize your Deriv account via OAuth 2.0 PKCE or scoped Personal Access Token. Framaks Trading never requests your Deriv password.
          </p>
        </div>

        {oauthError && (
          <div role="alert" className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-red-400 text-xs">
            Deriv OAuth Error: {oauthError}
          </div>
        )}
        {connectedParam && (
          <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4" />
            Deriv account connected successfully via OAuth 2.0.
          </div>
        )}

        {/* Section 1: Deriv Account Connection & Linked Accounts */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Connect Deriv Card */}
          <div className="surface-card p-5 space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-sky-400" />
                <h2 className="text-sm font-semibold">Connect Official Deriv API</h2>
              </div>
              {accounts.length > 0 && (
                <button
                  onClick={handleDisconnect}
                  disabled={disconnecting}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-500/15 hover:bg-red-500/25 text-red-400 text-xs font-semibold"
                >
                  <Unplug className="w-3.5 h-3.5" />
                  Disconnect
                </button>
              )}
            </div>

            {/* Method A: OAuth 2.0 PKCE */}
            <div className="surface-elevated p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold">Option 1: Deriv OAuth 2.0 (PKCE)</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-400 font-semibold">
                  Recommended for Web
                </span>
              </div>
              <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                Redirects to Deriv&apos;s official consent page (`auth.deriv.com/oauth2/auth`) using S256 PKCE and CSRF state validation.
              </p>
              {oauthConfigured ? (
                <a
                  href="/api/deriv/oauth/start"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
                >
                  Authorize with Deriv OAuth <ExternalLink className="w-3.5 h-3.5" />
                </a>
              ) : (
                <p className="text-[11px] text-amber-400">
                  Set <code>DERIV_OAUTH_CLIENT_ID</code> in server environment variables to enable one-click Deriv OAuth redirects, or connect below with a scoped Deriv PAT + App ID.
                </p>
              )}
            </div>

            {/* Method B: Scoped Personal Access Token + App ID */}
            <form onSubmit={handleConnectPat} className="surface-elevated p-4 space-y-3">
              <div className="text-xs font-semibold">
                Option 2: Deriv Personal Access Token (PAT) + App ID
              </div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Create a PAT app on{" "}
                <a
                  href="https://developers.deriv.com"
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-400 underline"
                >
                  developers.deriv.com
                </a>{" "}
                with <code>trade</code> and <code>account_manage</code> scopes. Credentials are verified live and encrypted at rest using AES-256-GCM.
              </p>
              <div>
                <label htmlFor="deriv-pat-token" className="block text-[11px] text-[var(--text-secondary)] mb-1">
                  Deriv Personal Access Token (PAT)
                </label>
                <input
                  id="deriv-pat-token"
                  type="password"
                  required
                  value={patToken}
                  onChange={(e) => setPatToken(e.target.value)}
                  placeholder="Paste scoped Deriv PAT"
                  className="input-field w-full font-mono-num"
                />
              </div>
              <div>
                <label htmlFor="deriv-pat-appid" className="block text-[11px] text-[var(--text-secondary)] mb-1">
                  Deriv App ID
                </label>
                <input
                  id="deriv-pat-appid"
                  type="text"
                  required
                  value={patAppId}
                  onChange={(e) => setPatAppId(e.target.value)}
                  placeholder="e.g. 12345"
                  className="input-field w-full font-mono-num"
                />
              </div>
              <button
                id="connect-deriv-pat-btn"
                type="submit"
                disabled={connecting}
                className="w-full py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-semibold"
              >
                {connecting ? "Verifying with Deriv API..." : "Verify & Connect Deriv Account"}
              </button>
            </form>
          </div>

          {/* Linked Demo & Real Accounts */}
          <div className="surface-card p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Authorized Deriv Accounts</h2>
              {accounts.length > 0 && (
                <button
                  onClick={async () => {
                    await fetch("/api/deriv/accounts", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "refresh" }),
                    });
                    await refreshSession();
                    pushToast({ title: "Synced", message: "Balances refreshed from Deriv REST API.", severity: "INFO" });
                  }}
                  className="inline-flex items-center gap-1 text-xs text-sky-400 hover:underline"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Refresh Balances
                </button>
              )}
            </div>

            {accounts.length === 0 ? (
              <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                No Deriv accounts connected yet. Connect via OAuth 2.0 or PAT on the left.
              </div>
            ) : (
              <div className="space-y-2.5">
                {accounts.map((acc) => {
                  const isCurrent = activeAccount?.derivAccountId === acc.derivAccountId;
                  return (
                    <div
                      key={acc.derivAccountId}
                      className={`p-3.5 rounded-lg border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                        isCurrent
                          ? "bg-[var(--bg-elevated)] border-sky-500/50"
                          : "bg-[var(--bg-canvas)] border-[var(--border-subtle)]"
                      }`}
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              acc.accountType === "REAL"
                                ? "bg-amber-500 text-slate-950"
                                : "bg-emerald-500 text-slate-950"
                            }`}
                          >
                            {acc.accountType}
                          </span>
                          <span className="font-mono-num text-sm font-semibold">
                            {acc.derivAccountId}
                          </span>
                          {isCurrent && (
                            <span className="text-[10px] text-sky-400 font-semibold">
                              • ACTIVE
                            </span>
                          )}
                        </div>
                        <div className="text-xs font-mono-num text-[var(--text-secondary)] mt-1">
                          Balance: <strong>{acc.balance.toFixed(2)} {acc.currency}</strong> · Status: {acc.status}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {acc.accountType === "DEMO" && (
                          <button
                            onClick={() => handleResetDemo(acc.derivAccountId)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[11px]"
                            title="Reset Deriv demo balance"
                          >
                            <RotateCcw className="w-3 h-3" /> Reset Demo
                          </button>
                        )}
                        {!isCurrent && (
                          <button
                            onClick={() => switchAccount(acc.derivAccountId)}
                            className="px-3 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
                          >
                            Switch Active
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Section 2: Profile, Security & Support */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* User Profile & Preferences */}
          <form onSubmit={saveProfile} className="surface-card p-5 space-y-3.5">
            <h2 className="text-sm font-semibold">Profile &amp; Preferences</h2>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Full Name</label>
              <input value={fullName} onChange={(e) => setFullName(e.target.value)} className="input-field w-full" />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Country</label>
              <input value={country} onChange={(e) => setCountry(e.target.value)} className="input-field w-full" />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Phone</label>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} className="input-field w-full" />
            </div>
            <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={emailNotifications}
                onChange={(e) => setEmailNotifications(e.target.checked)}
              />
              Enable email notifications for settlements &amp; price alerts
            </label>
            <button type="submit" className="w-full py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold">
              Save Preferences
            </button>
          </form>

          {/* Security & Password */}
          <div className="surface-card p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-sky-400" />
              <h2 className="text-sm font-semibold">Security &amp; Sessions</h2>
            </div>
            <form onSubmit={changePassword} className="space-y-2.5">
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Current password"
                className="input-field w-full text-xs"
              />
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="New password (8+ chars)"
                className="input-field w-full text-xs"
              />
              <button type="submit" className="w-full py-2 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-strong)] text-xs font-semibold inline-flex items-center justify-center gap-1.5">
                <Lock className="w-3.5 h-3.5" /> Update Password
              </button>
            </form>

            <div className="border-t border-[var(--border-subtle)] pt-3">
              <div className="text-[11px] font-semibold text-[var(--text-secondary)] mb-2">
                Recent Login Activity
              </div>
              <div className="space-y-1.5 max-h-36 overflow-y-auto text-[11px]">
                {(meta?.loginActivity || []).slice(0, 6).map((l) => (
                  <div key={l.id} className="flex items-center justify-between">
                    <span className={l.success ? "text-emerald-400" : "text-red-400"}>
                      {l.success ? "Success" : "Failed"} ({l.ipAddress || "local"})
                    </span>
                    <span className="text-[var(--text-muted)] font-mono-num">
                      {new Date(l.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Support Ticket */}
          <div className="surface-card p-5 space-y-3.5">
            <div className="flex items-center gap-2">
              <LifeBuoy className="w-4 h-4 text-sky-400" />
              <h2 className="text-sm font-semibold">Platform Support</h2>
            </div>
            <form onSubmit={submitTicket} className="space-y-2.5">
              <input
                required
                value={ticketSubject}
                onChange={(e) => setTicketSubject(e.target.value)}
                placeholder="Subject"
                className="input-field w-full text-xs"
              />
              <select
                value={ticketPriority}
                onChange={(e) => setTicketPriority(e.target.value as "LOW" | "MEDIUM" | "HIGH")}
                className="input-field w-full text-xs"
              >
                <option value="LOW">Priority: Low</option>
                <option value="MEDIUM">Priority: Medium</option>
                <option value="HIGH">Priority: High</option>
              </select>
              <textarea
                required
                rows={3}
                value={ticketMessage}
                onChange={(e) => setTicketMessage(e.target.value)}
                placeholder="Describe your issue or question..."
                className="input-field w-full text-xs"
              />
              <button type="submit" className="w-full py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold">
                Submit Support Ticket
              </button>
            </form>
            {(meta?.tickets || []).length > 0 && (
              <div className="border-t border-[var(--border-subtle)] pt-2.5 space-y-2 max-h-32 overflow-y-auto">
                {meta?.tickets.map((t) => (
                  <div key={t.id} className="text-[11px] surface-elevated p-2">
                    <div className="flex justify-between font-semibold">
                      <span className="truncate">{t.subject}</span>
                      <span className="text-sky-400">{t.status}</span>
                    </div>
                    {t.adminReply && (
                      <p className="text-[var(--text-secondary)] mt-1">Reply: {t.adminReply}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </AppShell>
  );
}

export default function AccountsPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[var(--bg-canvas)]" />}>
      <AccountsInner />
    </Suspense>
  );
}
