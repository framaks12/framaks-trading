import { NextResponse } from "next/server";
import { derivManager } from "@/lib/deriv/manager";
import { jsonError } from "@/lib/security";

const MARKET_LABELS: Record<string, string> = {
  synthetic_index: "Derived & Synthetic Indices",
  forex: "Forex",
  indices: "Stock Indices",
  commodities: "Commodities",
  cryptocurrency: "Cryptocurrencies",
  basket_index: "Basket Indices",
};

export async function GET() {
  try {
    const symbols = await derivManager.getActiveSymbols();
    const grouped: Record<string, typeof symbols> = {};
    for (const s of symbols) {
      const m = s.market || "other";
      if (!grouped[m]) grouped[m] = [];
      grouped[m].push(s);
    }

    const categories = Object.entries(grouped).map(([key, items]) => ({
      key,
      label: MARKET_LABELS[key] || key.replace(/_/g, " "),
      count: items.length,
      symbols: items.sort((a, b) =>
        a.underlying_symbol_name.localeCompare(b.underlying_symbol_name)
      ),
    }));

    return NextResponse.json({
      total: symbols.length,
      categories,
      symbols,
    });
  } catch (err) {
    return jsonError(
      (err as Error).message || "Unable to fetch live Deriv markets",
      502,
      "DERIV_MARKETS_ERROR"
    );
  }
}
