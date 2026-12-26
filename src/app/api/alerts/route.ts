import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { AuthError, requireUser } from "@/lib/auth";
import { derivManager } from "@/lib/deriv/manager";
import { jsonError, verifyCsrfOrigin } from "@/lib/security";

const createAlertSchema = z.object({
  symbol: z.string().min(2).max(30),
  symbolName: z.string().max(120).optional(),
  condition: z.enum(["ABOVE", "BELOW"]),
  targetPrice: z.number().positive(),
});

export async function GET(req: NextRequest) {
  try {
    const user = await requireUser(req);
    const symbol = req.nextUrl.searchParams.get("symbol")?.trim();
    const alerts = await prisma.priceAlert.findMany({
      where: { userId: user.id, ...(symbol ? { symbol } : {}) },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return NextResponse.json({
      alerts: alerts.map((a) => ({
        ...a,
        targetPrice: Number(a.targetPrice),
      })),
    });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to fetch price alerts", 500);
  }
}

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  try {
    const user = await requireUser(req);
    const body = await req.json();
    const parsed = createAlertSchema.safeParse(body);
    if (!parsed.success) return jsonError("Invalid price alert parameters", 400);

    const alert = await prisma.priceAlert.create({
      data: {
        userId: user.id,
        symbol: parsed.data.symbol,
        symbolName: parsed.data.symbolName || parsed.data.symbol,
        condition: parsed.data.condition,
        targetPrice: parsed.data.targetPrice,
      },
    });

    // Ensure server public tick stream is subscribed to monitor this alert in real time
    derivManager.subscribeTick(parsed.data.symbol).catch(() => {});

    return NextResponse.json(
      { alert: { ...alert, targetPrice: Number(alert.targetPrice) } },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to create price alert", 500);
  }
}

export async function DELETE(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  try {
    const user = await requireUser(req);
    const id = req.nextUrl.searchParams.get("id");
    if (!id) return jsonError("Alert id is required", 400);
    await prisma.priceAlert.deleteMany({ where: { id, userId: user.id } });
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to delete price alert", 500);
  }
}
