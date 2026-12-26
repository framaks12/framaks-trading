import { describe, it, expect, beforeAll } from "vitest";
import crypto from "crypto";
import {
  encryptSecret,
  decryptSecret,
  hashPassword,
  verifyPassword,
  generatePkcePair,
} from "../src/lib/crypto";
import {
  calculateSMA,
  calculateEMA,
  calculateRSI,
  calculateMACD,
  calculateBollingerBands,
} from "../src/lib/indicators";
import {
  checkRateLimit,
  acquireTradeIdempotencyLock,
  releaseTradeIdempotencyLock,
  sanitizeText,
} from "../src/lib/security";
import { automationEngine } from "../src/lib/automation/engine";

beforeAll(() => {
  if (!process.env.ENCRYPTION_KEY) {
    process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
  }
});

describe("Cryptography & Security Primitives", () => {
  it("encrypts and decrypts Deriv tokens with AES-256-GCM and rejects tampered ciphertext", () => {
    const secret = "deriv_pat_test_secret_token_9911";
    const enc = encryptSecret(secret);
    expect(enc.ciphertext).not.toContain(secret);
    expect(decryptSecret(enc)).toBe(secret);

    // Tamper auth tag -> must throw
    expect(() =>
      decryptSecret({ ...enc, authTag: Buffer.alloc(16, 1).toString("base64") })
    ).toThrow();
  });

  it("hashes passwords with unique per-user salts and verifies safely", () => {
    const h1 = hashPassword("StrongPass2026");
    const h2 = hashPassword("StrongPass2026");
    expect(h1).not.toBe(h2);
    expect(verifyPassword("StrongPass2026", h1)).toBe(true);
    expect(verifyPassword("WrongPass2026", h1)).toBe(false);
  });

  it("generates valid RFC 7636 PKCE S256 verifier/challenge pairs", () => {
    const pkce = generatePkcePair();
    expect(pkce.codeVerifier.length).toBeGreaterThanOrEqual(43);
    const expected = crypto
      .createHash("sha256")
      .update(pkce.codeVerifier)
      .digest("base64url");
    expect(pkce.codeChallenge).toBe(expected);
    expect(pkce.state.length).toBe(48);
  });

  it("enforces sliding-window rate limits and duplicate trade submission locks", () => {
    const key = `test-rl-${Date.now()}`;
    expect(checkRateLimit(key, 2, 10000).allowed).toBe(true);
    expect(checkRateLimit(key, 2, 10000).allowed).toBe(true);
    expect(checkRateLimit(key, 2, 10000).allowed).toBe(false);

    const lockKey = `test-trade-${Date.now()}`;
    expect(acquireTradeIdempotencyLock(lockKey, 5000)).toBe(true);
    expect(acquireTradeIdempotencyLock(lockKey, 5000)).toBe(false);
    releaseTradeIdempotencyLock(lockKey);
    expect(acquireTradeIdempotencyLock(lockKey, 5000)).toBe(true);
  });

  it("sanitizes unsafe HTML angle brackets in user text", () => {
    expect(sanitizeText("<script>alert(1)</script>Hello")).toBe("scriptalert(1)/scriptHello");
  });
});

describe("Technical Indicators & Strategy Signal Engine", () => {
  const sampleBars = Array.from({ length: 60 }, (_, i) => ({
    time: 1700000000 + i * 60,
    close: 100 + Math.sin(i / 4) * 5 + i * 0.2,
  }));

  it("calculates SMA, EMA, RSI, MACD, and Bollinger Bands accurately", () => {
    const sma = calculateSMA(sampleBars, 10);
    expect(sma.length).toBe(51);

    const ema = calculateEMA(sampleBars, 10);
    expect(ema.length).toBe(51);

    const rsi = calculateRSI(sampleBars, 14);
    expect(rsi.length).toBe(46);
    for (const pt of rsi) {
      expect(pt.value).toBeGreaterThanOrEqual(0);
      expect(pt.value).toBeLessThanOrEqual(100);
    }

    const macd = calculateMACD(sampleBars, 12, 26, 9);
    expect(macd.length).toBeGreaterThan(20);

    const bb = calculateBollingerBands(sampleBars, 20, 2);
    expect(bb.length).toBe(41);
    for (const pt of bb) {
      expect(pt.upper).toBeGreaterThanOrEqual(pt.middle);
      expect(pt.middle).toBeGreaterThanOrEqual(pt.lower);
    }
  });

  it("detects RSI oversold signal cleanly", () => {
    const downtrend = Array.from({ length: 30 }, (_, i) => ({
      time: 1700000000 + i * 60,
      close: 200 - i * 3,
    }));
    const sig = automationEngine.computeSignal(downtrend, {
      type: "RSI_THRESHOLD",
      direction: "CALL",
      rsiPeriod: 14,
      rsiOversold: 30,
    });
    expect(sig.triggered).toBe(true);
    expect(sig.metrics.rsi).toBeLessThanOrEqual(30);
  });
});
