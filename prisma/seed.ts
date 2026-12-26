import { PrismaClient, UserRole, Severity } from "@prisma/client";
import crypto from "crypto";

const prisma = new PrismaClient();

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

async function main() {
  const adminEmail =
    process.env.ADMIN_SEED_EMAIL || "admin@trading.framaks.online";
  const adminPassword =
    process.env.ADMIN_SEED_PASSWORD || "FramaksAdmin!2026";

  const existingAdmin = await prisma.user.findUnique({
    where: { email: adminEmail },
  });

  if (!existingAdmin) {
    const admin = await prisma.user.create({
      data: {
        email: adminEmail,
        passwordHash: hashPassword(adminPassword),
        role: UserRole.SUPER_ADMIN,
        emailVerifiedAt: new Date(),
        profile: {
          create: {
            fullName: "Framaks Platform Administrator",
            timezone: "UTC",
          },
        },
        preferences: {
          create: {
            theme: "DARK",
            defaultSymbol: "1HZ100V",
            defaultTimeframe: 60,
            defaultStake: 1.0,
          },
        },
      },
    });
    console.log(`Seeded SUPER_ADMIN account: ${admin.email}`);
  } else {
    console.log(`Admin account already exists: ${existingAdmin.email}`);
  }

  const defaultSettings = [
    {
      key: "maintenance_mode",
      valueJson: { enabled: false, message: "" },
      description: "Put the platform into read-only maintenance mode",
    },
    {
      key: "real_trading_enabled",
      valueJson: { enabled: true },
      description: "Allow users to execute trades on connected Real accounts",
    },
    {
      key: "automated_trading_enabled",
      valueJson: { enabled: true },
      description: "Allow users to activate automated trading strategies",
    },
    {
      key: "risk_disclosure",
      valueJson: {
        text: "Framaks Trading (trading.framaks.online) is an independent third-party trading platform powered by the official Deriv API. Trading derivatives and options carries a high level of risk and may result in the loss of all invested capital. Past performance is not indicative of future results.",
      },
      description: "Global trading risk disclosure banner",
    },
  ];

  for (const setting of defaultSettings) {
    await prisma.platformSetting.upsert({
      where: { key: setting.key },
      update: {},
      create: setting,
    });
  }

  const existingAnnouncement = await prisma.announcement.findFirst({
    where: { title: "Welcome to Framaks Trading" },
  });
  if (!existingAnnouncement) {
    await prisma.announcement.create({
      data: {
        title: "Welcome to Framaks Trading",
        body: "Connect your Deriv Demo or Real account via OAuth 2.0 or a scoped Personal Access Token to access live Deriv market streams, advanced charting, manual execution, and guarded automated strategies.",
        severity: Severity.INFO,
        isActive: true,
      },
    });
  }

  console.log("Database seed completed.");
}

main()
  .catch((err) => {
    console.error("Seed error:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
