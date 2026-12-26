import { NextRequest, NextResponse } from "next/server";
import { derivManager } from "@/lib/deriv/manager";
import { jsonError } from "@/lib/security";

export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("symbols")?.trim() || "";
  const symbols = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z0-9_]{2,30}$/.test(s))
    .slice(0, 15);

  if (symbols.length === 0) {
    return jsonError("Provide at least one valid symbol via ?symbols=1HZ100V", 400);
  }

  try {
    const quotes: Record<
      string,
      { symbol: string; quote: number; epoch: number; pip_size?: number; bid?: number; ask?: number }
    > = {};

    await Promise.all(
      symbols.map(async (symbol) => {
        let tick = derivManager.getLatestTick(symbol);
        if (!tick) {
          try {
            tick = (await derivManager.subscribeTick(symbol)) || undefined;
          } catch {}
        }
        if (tick) {
          quotes[symbol] = tick;
        }
      })
    );

    return NextResponse.json({
      ticks: quotes,
      health: derivManager.getHealthSnapshot(),
    });
  } catch (err) {
    return jsonError(
      (err as Error).message || "Unable to fetch live Deriv quotes",
      502
    );
  }
}
