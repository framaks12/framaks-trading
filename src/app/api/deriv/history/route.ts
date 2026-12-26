import { NextRequest, NextResponse } from "next/server";
import { derivManager } from "@/lib/deriv/manager";
import { jsonError } from "@/lib/security";

const ALLOWED_GRANULARITIES = new Set([60, 120, 180, 300, 600, 900, 1800, 3600, 7200, 14400, 28800, 86400]);

export async function GET(req: NextRequest) {
  const symbol = req.nextUrl.searchParams.get("symbol")?.trim();
  const style = req.nextUrl.searchParams.get("style") === "ticks" ? "ticks" : "candles";
  const granParam = Number(req.nextUrl.searchParams.get("granularity") || 60);
  const countParam = Number(req.nextUrl.searchParams.get("count") || 250);

  if (!symbol || !/^[A-Za-z0-9_]{2,30}$/.test(symbol)) {
    return jsonError("Valid symbol is required", 400);
  }
  const granularity = ALLOWED_GRANULARITIES.has(granParam) ? granParam : 60;
  const count = Math.min(1000, Math.max(20, isNaN(countParam) ? 250 : countParam));

  try {
    const data = await derivManager.getTicksHistory({
      symbol,
      style,
      granularity,
      count,
    });
    return NextResponse.json({
      symbol,
      style,
      granularity: style === "candles" ? granularity : 0,
      ...data,
    });
  } catch (err) {
    return jsonError(
      (err as Error).message || "Failed to retrieve historical market data",
      502
    );
  }
}
