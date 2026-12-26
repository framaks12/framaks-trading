import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { AuthError, requireUser } from "@/lib/auth";
import { jsonError, verifyCsrfOrigin } from "@/lib/security";
import { Prisma } from "@prisma/client";

const createSchema = z.object({
  symbol: z.string().min(2).max(30),
  drawingType: z.enum(["SUPPORT", "RESISTANCE", "TRENDLINE"]),
  label: z.string().max(60).optional(),
  data: z.record(z.unknown()),
});

export async function GET(req: NextRequest) {
  try {
    const user = await requireUser(req);
    const symbol = req.nextUrl.searchParams.get("symbol")?.trim();
    const drawings = await prisma.chartDrawing.findMany({
      where: { userId: user.id, ...(symbol ? { symbol } : {}) },
      orderBy: { createdAt: "asc" },
    });
    return NextResponse.json({ drawings });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to load chart drawings", 500);
  }
}

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  try {
    const user = await requireUser(req);
    const body = await req.json();
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return jsonError("Invalid drawing payload", 400);

    const drawing = await prisma.chartDrawing.create({
      data: {
        userId: user.id,
        symbol: parsed.data.symbol,
        drawingType: parsed.data.drawingType,
        label: parsed.data.label || parsed.data.drawingType,
        dataJson: parsed.data.data as Prisma.InputJsonValue,
      },
    });
    return NextResponse.json({ drawing }, { status: 201 });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to save chart drawing", 500);
  }
}

export async function DELETE(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  try {
    const user = await requireUser(req);
    const id = req.nextUrl.searchParams.get("id");
    const symbol = req.nextUrl.searchParams.get("symbol");
    if (id) {
      await prisma.chartDrawing.deleteMany({ where: { id, userId: user.id } });
    } else if (symbol) {
      await prisma.chartDrawing.deleteMany({ where: { symbol, userId: user.id } });
    } else {
      return jsonError("id or symbol is required", 400);
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to delete chart drawing", 500);
  }
}
