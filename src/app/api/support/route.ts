import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { AuthError, requireUser } from "@/lib/auth";
import { jsonError, sanitizeText, verifyCsrfOrigin } from "@/lib/security";

const createSchema = z.object({
  subject: z.string().min(4).max(160),
  message: z.string().min(10).max(2000),
  priority: z.enum(["LOW", "MEDIUM", "HIGH"]).default("MEDIUM"),
});

export async function GET(req: NextRequest) {
  try {
    const user = await requireUser(req);
    const tickets = await prisma.supportTicket.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
    });
    return NextResponse.json({ tickets });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to fetch support tickets", 500);
  }
}

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  try {
    const user = await requireUser(req);
    const body = await req.json();
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message || "Invalid support ticket", 400);
    }

    const ticket = await prisma.supportTicket.create({
      data: {
        userId: user.id,
        subject: sanitizeText(parsed.data.subject, 160),
        message: sanitizeText(parsed.data.message, 2000),
        priority: parsed.data.priority,
      },
    });
    return NextResponse.json({ ticket }, { status: 201 });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to submit support ticket", 500);
  }
}
