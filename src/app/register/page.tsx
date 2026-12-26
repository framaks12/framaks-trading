"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowRight, CheckCircle2, UserPlus } from "lucide-react";
import { useApp } from "@/components/providers/AppProvider";

export default function RegisterPage() {
  const router = useRouter();
  const { refreshSession } = useApp();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [country, setCountry] = useState("");
  const [acceptedRisk, setAcceptedRisk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verifyHint, setVerifyHint] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!acceptedRisk) {
      setError("You must acknowledge the third-party independence & trading risk disclosure.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName,
          email,
          password,
          country: country || undefined,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Registration failed");
        return;
      }
      await refreshSession();
      if (data.emailVerification?.verifyUrl) {
        setVerifyHint(data.emailVerification.verifyUrl);
      } else {
        router.push("/accounts");
      }
    } catch {
      setError("Network error during registration");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--bg-canvas)] px-4 py-10">
      <div className="w-full max-w-md surface-card p-6 sm:p-8 shadow-2xl">
        <div className="flex items-center gap-2.5 mb-6">
          <div className="w-9 h-9 rounded-lg bg-sky-600 flex items-center justify-center font-bold text-white text-sm">
            FT
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight">Create Framaks Account</h1>
            <p className="text-xs text-[var(--text-muted)]">
              Connect your Deriv account securely after signup
            </p>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-4 p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-red-400 text-xs flex items-center gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {verifyHint ? (
          <div className="space-y-4">
            <div className="p-4 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs space-y-2">
              <div className="flex items-center gap-2 text-emerald-400 font-semibold">
                <CheckCircle2 className="w-4 h-4" />
                Account Created Successfully
              </div>
              <p className="text-[var(--text-secondary)]">
                Verify your email address using the link below, or proceed directly to connect your Deriv account:
              </p>
              <a
                href={verifyHint}
                className="block font-mono-num text-[11px] text-sky-400 break-all underline"
              >
                {verifyHint}
              </a>
            </div>
            <button
              onClick={() => router.push("/accounts")}
              className="w-full py-2.5 px-4 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-sm font-semibold"
            >
              Continue to Deriv Account Setup →
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="reg-name" className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Full Name
              </label>
              <input
                id="reg-name"
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Alex Morgan"
                className="input-field w-full"
              />
            </div>

            <div>
              <label htmlFor="reg-email" className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Email Address
              </label>
              <input
                id="reg-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="trader@example.com"
                className="input-field w-full"
              />
            </div>

            <div>
              <label htmlFor="reg-password" className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Password (min 8 chars, 1 uppercase, 1 number)
              </label>
              <input
                id="reg-password"
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="StrongPass2026"
                className="input-field w-full"
              />
            </div>

            <div>
              <label htmlFor="reg-country" className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Country / Jurisdiction (Optional)
              </label>
              <input
                id="reg-country"
                type="text"
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                placeholder="Kenya"
                className="input-field w-full"
              />
            </div>

            <label className="flex items-start gap-2.5 text-xs text-[var(--text-secondary)] cursor-pointer">
              <input
                id="reg-risk-ack"
                type="checkbox"
                checked={acceptedRisk}
                onChange={(e) => setAcceptedRisk(e.target.checked)}
                className="mt-0.5 rounded border-[var(--border-strong)]"
              />
              <span>
                I understand Framaks Trading is an independent third-party platform using official Deriv APIs and that trading derivatives carries significant risk of financial loss.
              </span>
            </label>

            <button
              id="reg-submit"
              type="submit"
              disabled={submitting}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-sm font-semibold transition-colors"
            >
              <UserPlus className="w-4 h-4" />
              {submitting ? "Creating Account..." : "Create Account"}
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        )}

        <div className="mt-6 pt-5 border-t border-[var(--border-subtle)] text-center text-xs text-[var(--text-secondary)]">
          Already registered?{" "}
          <Link href="/login" className="text-sky-400 font-medium hover:underline">
            Sign in
          </Link>
        </div>
      </div>
    </div>
  );
}
