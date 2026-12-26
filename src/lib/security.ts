import { NextRequest, NextResponse } from "next/server";

interface RateBucket {
  timestamps: number[];
}

const rateBuckets = new Map<string, RateBucket>();
const tradeDedupeLocks = new Map<string, number>();

export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; remaining: number; retryAfterSec: number } {
  const now = Date.now();
  const bucket = rateBuckets.get(key) ?? { timestamps: [] };
  bucket.timestamps = bucket.timestamps.filter((ts) => now - ts < windowMs);

  if (bucket.timestamps.length >= maxRequests) {
    const oldest = bucket.timestamps[0];
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    rateBuckets.set(key, bucket);
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  bucket.timestamps.push(now);
  rateBuckets.set(key, bucket);
  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - bucket.timestamps.length),
    retryAfterSec: 0,
  };
}

export function acquireTradeIdempotencyLock(
  key: string,
  ttlMs = 8000
): boolean {
  const now = Date.now();
  // Clean expired locks opportunistically
  if (tradeDedupeLocks.size > 500) {
    for (const [k, exp] of tradeDedupeLocks.entries()) {
      if (exp <= now) tradeDedupeLocks.delete(k);
    }
  }
  const existing = tradeDedupeLocks.get(key);
  if (existing && existing > now) {
    return false;
  }
  tradeDedupeLocks.set(key, now + ttlMs);
  return true;
}

export function releaseTradeIdempotencyLock(key: string): void {
  tradeDedupeLocks.delete(key);
}

export function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  return req.headers.get("x-real-ip") || "127.0.0.1";
}

export function verifyCsrfOrigin(req: NextRequest): boolean {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return true;
  }
  const origin = req.headers.get("origin");
  if (!origin) {
    // Allow non-browser API clients / server-to-server calls without Origin
    return true;
  }
  const host = req.headers.get("host");
  if (!host) return false;
  try {
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.host === host) return true;
    const appUrl = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL;
    if (appUrl && new URL(appUrl).host === parsedOrigin.host) return true;
  } catch {
    return false;
  }
  return false;
}

export function sanitizeText(input: string, maxLen = 500): string {
  return input
    .replace(/[<>]/g, "")
    .trim()
    .slice(0, maxLen);
}

export function jsonError(
  message: string,
  status = 400,
  code?: string
): NextResponse {
  return NextResponse.json(
    { error: message, code: code || "REQUEST_ERROR" },
    { status }
  );
}
