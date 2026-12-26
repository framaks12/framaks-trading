import { NextRequest, NextResponse } from "next/server";
import { derivManager } from "@/lib/deriv/manager";
import { jsonError } from "@/lib/security";

export async function GET(req: NextRequest) {
  const symbol = req.nextUrl.searchParams.get("symbol")?.trim();
  if (!symbol || !/^[A-Za-z0-9_]{2,30}$/.test(symbol)) {
    return jsonError("Valid symbol query parameter is required", 400);
  }
  try {
    const available = await derivManager.getContractsFor(symbol);
    return NextResponse.json({ symbol, available });
  } catch (err) {
    return jsonError(
      (err as Error).message || "Failed to load contracts for symbol",
      502
    );
  }
}
