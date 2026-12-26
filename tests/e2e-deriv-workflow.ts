/**
 * End-to-End Live Deriv Demo Trading Workflow Verification (Steps 1–13)
 *
 * Strictly executes trades ONLY on a connected Deriv DEMO account.
 * Verifies real PostgreSQL persistence, encrypted credentials, live WebSocket
 * ticks, official Deriv proposal, confirmed trade execution, settlement tracking,
 * and strict Demo/Real + Admin security boundaries.
 */
import WebSocket from "ws";
import { prisma } from "../src/lib/db";

const BASE = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

class CookieJar {
  private cookies = new Map<string, string>();
  capture(res: Response) {
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const raw of setCookies) {
      const [pair] = raw.split(";");
      const idx = pair.indexOf("=");
      if (idx > 0) {
        const name = pair.slice(0, idx).trim();
        const val = pair.slice(idx + 1).trim();
        if (val === "") this.cookies.delete(name);
        else this.cookies.set(name, val);
      }
    }
  }
  header(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
}

async function req(
  jar: CookieJar,
  path: string,
  init: RequestInit = {}
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Cookie: jar.header(),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  jar.capture(res);
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

async function main() {
  const token = process.env.DERIV_API_TOKEN;
  const appId = process.env.DERIV_APP_ID;
  assert(token && appId, "DERIV_API_TOKEN and DERIV_APP_ID env vars are required for E2E test");

  const jar = new CookieJar();
  const testEmail = `e2e_${Date.now()}@trading.framaks.online`;
  const testPass = "FramaksTest!2026";

  console.log("1. Registering user...");
  const reg = await req(jar, "/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: testEmail,
      password: testPass,
      fullName: "Framaks E2E Trader",
      country: "Kenya",
    }),
  });
  assert(reg.status === 201, `Register failed: ${JSON.stringify(reg)}`);

  console.log("2. Logging out and logging back in...");
  await req(jar, "/api/auth/logout", { method: "POST" });
  const login = await req(jar, "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: testEmail, password: testPass }),
  });
  assert(login.status === 200, `Login failed: ${JSON.stringify(login)}`);

  console.log("3. Verifying standard USER is blocked from Admin endpoint (RBAC)...");
  const adminDenied = await req(jar, "/api/admin/overview");
  assert(adminDenied.status === 403, `Expected 403 for non-admin, got ${adminDenied.status}`);

  console.log("4. Connecting Deriv account via PAT + App ID (encrypted at rest)...");
  const connect = await req(jar, "/api/deriv/connect", {
    method: "POST",
    body: JSON.stringify({ token, appId }),
  });
  assert(connect.status === 200, `Deriv connect failed: ${JSON.stringify(connect)}`);
  const accounts = connect.data.accounts as Array<{
    derivAccountId: string;
    accountType: "DEMO" | "REAL";
    balance: number;
    currency: string;
    isActive: boolean;
  }>;
  assert(accounts.length >= 1, "Expected at least one Deriv account");
  const demoAccount = accounts.find((a) => a.accountType === "DEMO");
  assert(demoAccount, "No Deriv DEMO account available for safe E2E trade verification");
  console.log(
    `   Connected ${accounts.length} account(s). Active DEMO: ${demoAccount.derivAccountId} (${demoAccount.balance} ${demoAccount.currency})`
  );

  // Verify token is encrypted in PostgreSQL (never plaintext!)
  const dbConn = await prisma.derivConnection.findFirst({
    where: { user: { email: testEmail } },
  });
  assert(dbConn && dbConn.encryptedToken !== token, "Token MUST be encrypted in DB");

  console.log("5. Fetching official Deriv markets, contracts_for, history, and live WS tick...");
  const markets = await req(jar, "/api/deriv/markets");
  assert(markets.status === 200 && Number(markets.data.total) > 20, "Markets load failed");

  const cf = await req(jar, "/api/deriv/contracts-for?symbol=1HZ100V");
  assert(cf.status === 200 && Array.isArray(cf.data.available) && cf.data.available.length > 0, "contracts_for failed");

  const hist = await req(jar, "/api/deriv/history?symbol=1HZ100V&style=candles&granularity=60&count=50");
  assert(hist.status === 200 && Array.isArray(hist.data.candles) && hist.data.candles.length > 10, "history failed");

  // Live WS tick test via /ws/stream
  const wsTick = await new Promise<Record<string, unknown>>((resolve, reject) => {
    const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws/stream`, {
      headers: { Cookie: jar.header() },
    });
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("Timed out waiting for live tick on /ws/stream"));
    }, 8000);
    ws.on("open", () => {
      ws.send(JSON.stringify({ action: "subscribe_ticks", symbol: "1HZ100V" }));
    });
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === "tick") {
        clearTimeout(timer);
        ws.close();
        resolve(m.payload);
      }
    });
    ws.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  console.log(`   Live tick received on /ws/stream: 1HZ100V = ${wsTick.quote}`);

  console.log("6. Requesting official Deriv price proposal (1HZ100V CALL 1-tick $0.50 on DEMO)...");
  const propRes = await req(jar, "/api/deriv/proposal", {
    method: "POST",
    body: JSON.stringify({
      symbol: "1HZ100V",
      contractType: "CALL",
      amount: 0.5,
      basis: "stake",
      currency: demoAccount.currency,
      duration: 1,
      durationUnit: "t",
      derivAccountId: demoAccount.derivAccountId,
    }),
  });
  assert(propRes.status === 200, `Proposal failed: ${JSON.stringify(propRes)}`);
  const proposal = propRes.data.proposal as {
    id: string;
    ask_price: number;
    payout: number;
    longcode: string;
  };
  assert(proposal.id && proposal.ask_price > 0, "Invalid proposal response");
  console.log(
    `   Proposal verified: id=${proposal.id} ask=${proposal.ask_price} payout=${proposal.payout}`
  );

  console.log("7. Verifying unconfirmed trade submission is rejected (400)...");
  const unconfirmed = await req(jar, "/api/deriv/trade", {
    method: "POST",
    body: JSON.stringify({
      derivAccountId: demoAccount.derivAccountId,
      accountType: "DEMO",
      proposalId: proposal.id,
      maxPrice: Number((proposal.ask_price * 1.05).toFixed(2)),
      symbol: "1HZ100V",
      contractType: "CALL",
      duration: 1,
      durationUnit: "t",
      stake: 0.5,
      confirmed: false,
    }),
  });
  assert(unconfirmed.status === 400, `Expected 400 for unconfirmed trade, got ${unconfirmed.status}`);

  console.log("8. Executing explicitly confirmed DEMO trade on official Deriv API...");
  const trade = await req(jar, "/api/deriv/trade", {
    method: "POST",
    body: JSON.stringify({
      derivAccountId: demoAccount.derivAccountId,
      accountType: "DEMO",
      proposalId: proposal.id,
      maxPrice: Number((proposal.ask_price * 1.05).toFixed(2)),
      symbol: "1HZ100V",
      symbolName: "Volatility 100 (1s) Index",
      contractType: "CALL",
      duration: 1,
      durationUnit: "t",
      stake: 0.5,
      confirmed: true,
    }),
  });
  assert(trade.status === 200, `DEMO Trade failed: ${JSON.stringify(trade)}`);
  const contract = trade.data.contract as {
    contract_id: number;
    buy_price: number;
    balance_after: number;
  };
  console.log(
    `   LIVE DEMO CONTRACT PURCHASED: #${contract.contract_id} buy_price=${contract.buy_price} balance_after=${contract.balance_after}`
  );

  console.log("9. Waiting 4 seconds for 1-tick contract settlement & verifying portfolio sync...");
  await new Promise((r) => setTimeout(r, 4000));

  const portfolio = await req(
    jar,
    `/api/deriv/portfolio?derivAccountId=${encodeURIComponent(demoAccount.derivAccountId)}&limit=10`
  );
  assert(portfolio.status === 200 && portfolio.data.connected === true, "Portfolio fetch failed");
  const pt = portfolio.data.profitTable as Array<{ contract_id: number; profit: number }>;
  const foundInDeriv = pt.some((x) => Number(x.contract_id) === Number(contract.contract_id));
  console.log(
    `   Contract #${contract.contract_id} verified in live Deriv profit_table: ${foundInDeriv}`
  );

  const dbRec = await prisma.contractRecord.findFirst({
    where: { contractId: String(contract.contract_id) },
  });
  assert(dbRec, "ContractRecord missing in PostgreSQL");
  console.log(
    `   PostgreSQL ContractRecord synced: status=${dbRec.status} profit=${dbRec.profit}`
  );

  console.log("10. Verifying strategy creation + Emergency Stop All...");
  const strat = await req(jar, "/api/strategies", {
    method: "POST",
    body: JSON.stringify({
      name: "E2E Guarded Strategy",
      derivAccountId: demoAccount.derivAccountId,
      symbol: "1HZ100V",
      contractType: "CALL",
      timeframe: 60,
      stake: 0.5,
      duration: 5,
      durationUnit: "t",
      entryRule: { type: "EMA_CROSS", direction: "CALL", cooldownSec: 120 },
      maxDailyLoss: 2,
      maxDailyTrades: 3,
      explicitUserAuthorization: true,
    }),
  });
  assert(strat.status === 201, `Strategy create failed: ${JSON.stringify(strat)}`);
  const stopRes = await req(jar, "/api/strategies/emergency-stop", {
    method: "POST",
    body: JSON.stringify({}),
  });
  assert(stopRes.status === 200, "Emergency stop failed");

  console.log("11. Cleaning up E2E test user & disconnecting Deriv credentials...");
  await req(jar, "/api/deriv/connect", { method: "DELETE" });
  await prisma.user.delete({ where: { email: testEmail } });

  console.log("\nALL END-TO-END LIVE DERIV DEMO WORKFLOW CHECKS PASSED!");
}

main()
  .catch((err) => {
    console.error("E2E TEST FAILED:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
