import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { derivManager } from "@/lib/deriv/manager";

export async function GET() {
  let dbStatus = "ok";
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    dbStatus = "error";
  }

  return NextResponse.json({
    status: dbStatus === "ok" ? "healthy" : "degraded",
    service: "Framaks Trading",
    domain: "trading.framaks.online",
    database: dbStatus,
    deriv: derivManager.getHealthSnapshot(),
    uptimeSec: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
}
