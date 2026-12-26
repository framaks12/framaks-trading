import { EventEmitter } from "events";
import { AccountType, ContractStatus, NotificationCategory, Prisma, Severity } from "@prisma/client";
import { prisma } from "@/lib/db";
import { decryptSecret } from "@/lib/crypto";
import { createNotification } from "@/lib/session-core";
import { DerivWsClient } from "./ws-client";
import { getDerivAccounts, requestDerivWsOtp } from "./rest";
import {
  DerivActiveSymbol,
  DerivAuthCredentials,
  DerivBuyResponse,
  DerivCandle,
  DerivContractForItem,
  DerivOpenContract,
  DerivProfitTableTx,
  DerivProposalRequest,
  DerivProposalResponse,
  DerivStatementTx,
  DerivTick,
  WsConnectionStatus,
} from "./types";

const DERIV_PUBLIC_WS_URL =
  process.env.DERIV_PUBLIC_WS_URL ||
  "wss://api.derivws.com/trading/v1/options/ws/public";

interface AccountSession {
  key: string;
  userId: string;
  derivAccountId: string;
  accountType: AccountType;
  client: DerivWsClient;
  lastUsedAt: number;
  subscribedContracts: Set<number>;
  balanceSubscribed: boolean;
}

class DerivConnectionManager extends EventEmitter {
  private publicClient: DerivWsClient;
  private accountSessions = new Map<string, AccountSession>();
  private activeSymbolsCache: { data: DerivActiveSymbol[]; fetchedAt: number } | null = null;
  private contractsForCache = new Map<string, { data: DerivContractForItem[]; fetchedAt: number }>();
  private tickRefCounts = new Map<string, number>();
  private tickSubscriptionIds = new Map<string, string>();
  private latestTicks = new Map<string, DerivTick>();
  private cleanupInterval: NodeJS.Timeout | null = null;
  private alertCheckInFlight = new Set<string>();

  constructor() {
    super();
    this.setMaxListeners(200);
    this.publicClient = new DerivWsClient("public", async () => DERIV_PUBLIC_WS_URL);

    this.publicClient.on("tick", (msg: { tick?: DerivTick; subscription?: { id?: string } }) => {
      if (!msg.tick) return;
      const tick = msg.tick;
      if (msg.subscription?.id) {
        this.tickSubscriptionIds.set(tick.symbol, msg.subscription.id);
      }
      this.latestTicks.set(tick.symbol, tick);
      this.emit("tick", tick);
      this.evaluatePriceAlerts(tick).catch(() => {});
    });

    this.publicClient.on("connected", () => {
      // Restore active public tick subscriptions on reconnect
      for (const [symbol, count] of this.tickRefCounts.entries()) {
        if (count > 0) {
          this.publicClient
            .request({ ticks: symbol, subscribe: 1 })
            .then((res) => {
              const subId = (res.subscription as { id?: string } | undefined)?.id;
              if (subId) this.tickSubscriptionIds.set(symbol, subId);
            })
            .catch(() => {});
        }
      }
    });

    this.publicClient.on("status", (status: WsConnectionStatus) => {
      this.emit("publicStatus", status);
    });

    // Periodically close idle account WebSocket sessions (> 15 min idle without open contracts)
    this.cleanupInterval = setInterval(() => {
      const now = Date.now();
      for (const [key, session] of this.accountSessions.entries()) {
        if (
          now - session.lastUsedAt > 15 * 60 * 1000 &&
          session.subscribedContracts.size === 0
        ) {
          session.client.close();
          this.accountSessions.delete(key);
        }
      }
    }, 60000);
  }

  private async evaluatePriceAlerts(tick: DerivTick) {
    if (this.alertCheckInFlight.has(tick.symbol)) return;
    this.alertCheckInFlight.add(tick.symbol);
    try {
      const alerts = await prisma.priceAlert.findMany({
        where: { symbol: tick.symbol, isActive: true, triggered: false },
      });
      for (const alert of alerts) {
        const target = Number(alert.targetPrice);
        const hit =
          (alert.condition === "ABOVE" && tick.quote >= target) ||
          (alert.condition === "BELOW" && tick.quote <= target);
        if (hit) {
          await prisma.priceAlert.update({
            where: { id: alert.id },
            data: { triggered: true, triggeredAt: new Date(), isActive: false },
          });
          await createNotification({
            userId: alert.userId,
            category: NotificationCategory.ALERT,
            severity: Severity.WARNING,
            title: `Price Alert Triggered: ${alert.symbolName || alert.symbol}`,
            message: `${alert.symbol} reached ${tick.quote} (${alert.condition} ${target}).`,
            metadata: { symbol: alert.symbol, quote: tick.quote, target, condition: alert.condition },
            sendEmail: true,
          });
          this.emit("userEvent", {
            userId: alert.userId,
            type: "price_alert_triggered",
            payload: { alertId: alert.id, symbol: alert.symbol, quote: tick.quote, target, condition: alert.condition },
          });
        }
      }
    } finally {
      this.alertCheckInFlight.delete(tick.symbol);
    }
  }

  async getActiveSymbols(): Promise<DerivActiveSymbol[]> {
    const now = Date.now();
    if (this.activeSymbolsCache && now - this.activeSymbolsCache.fetchedAt < 5 * 60 * 1000) {
      return this.activeSymbolsCache.data;
    }
    const resp = await this.publicClient.request<{ active_symbols?: DerivActiveSymbol[] }>({
      active_symbols: "brief",
    });
    const list = Array.isArray(resp.active_symbols) ? resp.active_symbols : [];
    this.activeSymbolsCache = { data: list, fetchedAt: now };
    return list;
  }

  async getContractsFor(symbol: string): Promise<DerivContractForItem[]> {
    const now = Date.now();
    const cached = this.contractsForCache.get(symbol);
    if (cached && now - cached.fetchedAt < 60 * 1000) {
      return cached.data;
    }
    const resp = await this.publicClient.request<{
      contracts_for?: { available?: DerivContractForItem[] };
    }>({
      contracts_for: symbol,
    });
    const available = resp.contracts_for?.available || [];
    this.contractsForCache.set(symbol, { data: available, fetchedAt: now });
    return available;
  }

  async getTicksHistory(params: {
    symbol: string;
    style: "ticks" | "candles";
    granularity?: number;
    count?: number;
  }): Promise<{
    pipSize: number;
    candles?: DerivCandle[];
    ticks?: { time: number; price: number }[];
  }> {
    const req: Record<string, unknown> = {
      ticks_history: params.symbol,
      end: "latest",
      count: Math.min(1000, Math.max(10, params.count || 200)),
      style: params.style,
      adjust_start_time: 1,
    };
    if (params.style === "candles") {
      req.granularity = params.granularity || 60;
    }
    const resp = await this.publicClient.request<{
      pip_size?: number;
      candles?: DerivCandle[];
      history?: { prices?: number[]; times?: number[] };
    }>(req);

    const pipSize = Number(resp.pip_size ?? 2);
    if (params.style === "candles") {
      return {
        pipSize,
        candles: (resp.candles || []).map((c) => ({
          epoch: Number(c.epoch),
          open: Number(c.open),
          high: Number(c.high),
          low: Number(c.low),
          close: Number(c.close),
        })),
      };
    }

    const prices = resp.history?.prices || [];
    const times = resp.history?.times || [];
    const ticks = times.map((t, idx) => ({
      time: Number(t),
      price: Number(prices[idx]),
    }));
    return { pipSize, ticks };
  }

  async subscribeTick(symbol: string): Promise<DerivTick | null> {
    const current = this.tickRefCounts.get(symbol) || 0;
    this.tickRefCounts.set(symbol, current + 1);
    if (current === 0) {
      try {
        const res = await this.publicClient.request<{
          tick?: DerivTick;
          subscription?: { id?: string };
        }>({
          ticks: symbol,
          subscribe: 1,
        });
        if (res.subscription?.id) {
          this.tickSubscriptionIds.set(symbol, res.subscription.id);
        }
        if (res.tick) {
          this.latestTicks.set(symbol, res.tick);
          return res.tick;
        }
      } catch (err) {
        this.tickRefCounts.set(symbol, Math.max(0, (this.tickRefCounts.get(symbol) || 1) - 1));
        throw err;
      }
    }
    return this.latestTicks.get(symbol) || null;
  }

  async unsubscribeTick(symbol: string): Promise<void> {
    const current = this.tickRefCounts.get(symbol) || 0;
    const next = Math.max(0, current - 1);
    if (next === 0) {
      this.tickRefCounts.delete(symbol);
      const subId = this.tickSubscriptionIds.get(symbol);
      this.tickSubscriptionIds.delete(symbol);
      if (subId) {
        this.publicClient.request({ forget: subId }).catch(() => {});
      }
    } else {
      this.tickRefCounts.set(symbol, next);
    }
  }

  getLatestTick(symbol: string): DerivTick | undefined {
    return this.latestTicks.get(symbol);
  }

  async getDecryptedCredentialsForAccount(
    userId: string,
    derivAccountId: string
  ): Promise<{
    creds: DerivAuthCredentials;
    account: {
      id: string;
      derivAccountId: string;
      accountType: AccountType;
      currency: string;
      connectionId: string;
    };
  }> {
    const account = await prisma.derivAccount.findUnique({
      where: { userId_derivAccountId: { userId, derivAccountId } },
      include: { connection: true },
    });

    if (!account || account.connection.status !== "CONNECTED") {
      throw new Error(
        "No active Deriv account connection found. Please connect or re-authorize your Deriv account."
      );
    }

    if (account.connection.expiresAt && account.connection.expiresAt < new Date()) {
      await prisma.derivConnection.update({
        where: { id: account.connection.id },
        data: { status: "EXPIRED", lastError: "Access token expired" },
      });
      throw new Error(
        "Deriv authorization token has expired. Please reconnect your Deriv account."
      );
    }

    const token = decryptSecret({
      ciphertext: account.connection.encryptedToken,
      iv: account.connection.tokenIv,
      authTag: account.connection.tokenAuthTag,
    });

    let appId: string | null = null;
    if (
      account.connection.encryptedAppId &&
      account.connection.appIdIv &&
      account.connection.appIdAuthTag
    ) {
      appId = decryptSecret({
        ciphertext: account.connection.encryptedAppId,
        iv: account.connection.appIdIv,
        authTag: account.connection.appIdAuthTag,
      });
    }

    return {
      creds: {
        authMethod: account.connection.authMethod,
        token,
        appId,
      },
      account: {
        id: account.id,
        derivAccountId: account.derivAccountId,
        accountType: account.accountType,
        currency: account.currency,
        connectionId: account.connectionId,
      },
    };
  }

  async getAccountSession(
    userId: string,
    derivAccountId: string
  ): Promise<AccountSession> {
    const key = `${userId}:${derivAccountId}`;
    const existing = this.accountSessions.get(key);
    if (existing) {
      existing.lastUsedAt = Date.now();
      await existing.client.ensureConnected();
      return existing;
    }

    const { account } = await this.getDecryptedCredentialsForAccount(
      userId,
      derivAccountId
    );

    const client = new DerivWsClient(
      `acct:${derivAccountId}`,
      async () => {
        const fresh = await this.getDecryptedCredentialsForAccount(
          userId,
          derivAccountId
        );
        const otp = await requestDerivWsOtp(fresh.creds, derivAccountId);
        return otp.url;
      }
    );

    const session: AccountSession = {
      key,
      userId,
      derivAccountId,
      accountType: account.accountType,
      client,
      lastUsedAt: Date.now(),
      subscribedContracts: new Set<number>(),
      balanceSubscribed: false,
    };

    client.on("balance", async (msg: { balance?: { balance: number; currency: string; loginid: string } }) => {
      if (!msg.balance) return;
      const bal = Number(msg.balance.balance);
      await prisma.derivAccount
        .update({
          where: { userId_derivAccountId: { userId, derivAccountId } },
          data: { balance: bal, lastSyncedAt: new Date() },
        })
        .catch(() => {});

      this.emit("userEvent", {
        userId,
        type: "balance",
        payload: {
          derivAccountId,
          accountType: account.accountType,
          balance: bal,
          currency: msg.balance.currency,
        },
      });
    });

    client.on(
      "proposal_open_contract",
      async (msg: { proposal_open_contract?: DerivOpenContract }) => {
        const poc = msg.proposal_open_contract;
        if (!poc || !poc.contract_id) return;
        await this.syncOpenContractUpdate(userId, derivAccountId, account.accountType, poc);
      }
    );

    client.on("transaction", (msg: { transaction?: Record<string, unknown> }) => {
      if (!msg.transaction) return;
      this.emit("userEvent", {
        userId,
        type: "transaction",
        payload: {
          derivAccountId,
          accountType: account.accountType,
          transaction: msg.transaction,
        },
      });
    });

    client.on("status", (status: WsConnectionStatus) => {
      this.emit("userEvent", {
        userId,
        type: "account_ws_status",
        payload: { derivAccountId, accountType: account.accountType, status },
      });
    });

    client.on("connected", () => {
      // Subscribe to real-time balance & transactions on connect/reconnect
      client
        .request({ balance: 1, subscribe: 1 })
        .then(() => {
          session.balanceSubscribed = true;
        })
        .catch(() => {});
      client.request({ transaction: 1, subscribe: 1 }).catch(() => {});
      for (const contractId of session.subscribedContracts) {
        client
          .request({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1 })
          .catch(() => {});
      }
    });

    this.accountSessions.set(key, session);
    try {
      await client.ensureConnected();
    } catch (err) {
      this.accountSessions.delete(key);
      throw err;
    }
    return session;
  }

  private async syncOpenContractUpdate(
    userId: string,
    derivAccountId: string,
    accountType: AccountType,
    poc: DerivOpenContract
  ) {
    const contractIdStr = String(poc.contract_id);
    const isSettled = poc.is_sold === 1 || poc.is_expired === 1 || poc.status === "won" || poc.status === "lost" || poc.status === "sold";
    let status: ContractStatus = ContractStatus.OPEN;
    if (isSettled) {
      if (poc.status === "won" || (poc.profit !== undefined && poc.profit > 0)) {
        status = ContractStatus.WON;
      } else if (poc.status === "lost" || (poc.profit !== undefined && poc.profit < 0)) {
        status = ContractStatus.LOST;
      } else {
        status = ContractStatus.SOLD;
      }
    }

    const existing = await prisma.contractRecord.findUnique({
      where: {
        userId_derivAccountId_contractId: {
          userId,
          derivAccountId,
          contractId: contractIdStr,
        },
      },
    });

    if (existing) {
      const wasOpen = existing.status === ContractStatus.OPEN;
      await prisma.contractRecord.update({
        where: { id: existing.id },
        data: {
          status,
          sellPrice: poc.sell_price !== undefined ? poc.sell_price : existing.sellPrice,
          profit: poc.profit !== undefined ? poc.profit : existing.profit,
          entrySpot: poc.entry_spot !== undefined ? poc.entry_spot : existing.entrySpot,
          exitSpot: poc.exit_tick !== undefined ? poc.exit_tick : existing.exitSpot,
          sellTime: poc.sell_time ? new Date(poc.sell_time * 1000) : existing.sellTime,
          rawJson: poc as unknown as Prisma.InputJsonValue,
        },
      });

      if (wasOpen && isSettled) {
        const session = this.accountSessions.get(`${userId}:${derivAccountId}`);
        session?.subscribedContracts.delete(poc.contract_id);

        const profitNum = Number(poc.profit ?? 0);
        // Track strategy daily loss if automated
        if (existing.strategyId && profitNum < 0) {
          await prisma.automatedStrategy
            .update({
              where: { id: existing.strategyId },
              data: {
                dailyLossAmount: { increment: Math.abs(profitNum) },
              },
            })
            .catch(() => {});
        }
        if (existing.strategyId) {
          await prisma.strategyExecutionLog
            .create({
              data: {
                strategyId: existing.strategyId,
                userId,
                level: "TRADE",
                message: `Automated contract #${contractIdStr} settled (${status}): ${profitNum >= 0 ? "+" : ""}${profitNum.toFixed(2)} ${existing.currency}`,
                contractId: contractIdStr,
                profit: profitNum,
              },
            })
            .catch(() => {});
        }

        await createNotification({
          userId,
          category: NotificationCategory.SETTLEMENT,
          severity: profitNum >= 0 ? Severity.SUCCESS : Severity.WARNING,
          title: `Contract Settled (${status})`,
          message: `${existing.symbol} (${existing.contractType}) [${accountType}] settled with P&L ${profitNum >= 0 ? "+" : ""}${profitNum.toFixed(2)} ${existing.currency}.`,
          metadata: {
            contractId: contractIdStr,
            derivAccountId,
            accountType,
            profit: profitNum,
            status,
          },
          sendEmail: true,
        });
      }
    }

    this.emit("userEvent", {
      userId,
      type: "proposal_open_contract",
      payload: {
        derivAccountId,
        accountType,
        contract: poc,
      },
    });
  }

  async getProposal(
    userId: string | null,
    derivAccountId: string | null,
    params: DerivProposalRequest
  ): Promise<DerivProposalResponse> {
    const req: Record<string, unknown> = {
      proposal: 1,
      amount: params.amount,
      basis: params.basis,
      contract_type: params.contract_type,
      currency: params.currency,
      underlying_symbol: params.underlying_symbol,
    };
    if (params.duration !== undefined) req.duration = params.duration;
    if (params.duration_unit) req.duration_unit = params.duration_unit;
    if (params.barrier !== undefined && params.barrier !== "") req.barrier = params.barrier;
    if (params.barrier2 !== undefined && params.barrier2 !== "") req.barrier2 = params.barrier2;
    if (params.multiplier !== undefined) req.multiplier = params.multiplier;
    if (params.growth_rate !== undefined) req.growth_rate = params.growth_rate;
    if (params.limit_order && (params.limit_order.stop_loss || params.limit_order.take_profit)) {
      req.limit_order = params.limit_order;
    }

    const client =
      userId && derivAccountId
        ? (await this.getAccountSession(userId, derivAccountId)).client
        : this.publicClient;

    const resp = await client.request<{ proposal?: DerivProposalResponse }>(req);
    if (!resp.proposal) {
      throw new Error("Deriv API did not return a valid proposal");
    }
    return resp.proposal;
  }

  async buyContract(params: {
    userId: string;
    derivAccountId: string;
    proposalId: string;
    maxPrice: number;
    symbol: string;
    symbolName?: string;
    contractType: string;
    duration?: number;
    durationUnit?: string;
    basis?: string;
    currency: string;
    stake: number;
    isAutomated?: boolean;
    strategyId?: string;
  }): Promise<{ buy: DerivBuyResponse; recordId: string }> {
    const session = await this.getAccountSession(
      params.userId,
      params.derivAccountId
    );
    const resp = await session.client.request<{ buy?: DerivBuyResponse }>({
      buy: params.proposalId,
      price: params.maxPrice,
    });

    if (!resp.buy || !resp.buy.contract_id) {
      throw new Error("Deriv API buy request did not return a confirmed contract");
    }

    const buy = resp.buy;
    const contractIdStr = String(buy.contract_id);

    // Update account balance from verified buy response
    await prisma.derivAccount.update({
      where: {
        userId_derivAccountId: {
          userId: params.userId,
          derivAccountId: params.derivAccountId,
        },
      },
      data: {
        balance: buy.balance_after,
        lastSyncedAt: new Date(),
      },
    });

    const record = await prisma.contractRecord.upsert({
      where: {
        userId_derivAccountId_contractId: {
          userId: params.userId,
          derivAccountId: params.derivAccountId,
          contractId: contractIdStr,
        },
      },
      create: {
        userId: params.userId,
        derivAccountId: params.derivAccountId,
        accountType: session.accountType,
        contractId: contractIdStr,
        transactionId: String(buy.transaction_id),
        symbol: params.symbol,
        symbolName: params.symbolName || params.symbol,
        contractType: params.contractType,
        duration: params.duration ?? null,
        durationUnit: params.durationUnit ?? null,
        basis: params.basis || "stake",
        currency: params.currency,
        stake: params.stake,
        buyPrice: buy.buy_price,
        payout: buy.payout,
        status: ContractStatus.OPEN,
        isAutomated: Boolean(params.isAutomated),
        strategyId: params.strategyId || null,
        longcode: buy.longcode,
        shortcode: buy.shortcode,
        purchaseTime: new Date(buy.purchase_time * 1000),
      },
      update: {
        buyPrice: buy.buy_price,
        payout: buy.payout,
      },
    });

    // Subscribe to live open contract monitoring immediately
    session.subscribedContracts.add(buy.contract_id);
    session.client
      .request({
        proposal_open_contract: 1,
        contract_id: buy.contract_id,
        subscribe: 1,
      })
      .then((pocResp) => {
        const poc = (pocResp as { proposal_open_contract?: DerivOpenContract })
          .proposal_open_contract;
        if (poc) {
          this.syncOpenContractUpdate(
            params.userId,
            params.derivAccountId,
            session.accountType,
            poc
          ).catch(() => {});
        }
      })
      .catch(() => {});

    await createNotification({
      userId: params.userId,
      category: NotificationCategory.TRADE,
      severity: Severity.INFO,
      title: `${params.isAutomated ? "[AUTOMATED] " : ""}Trade Executed (${session.accountType})`,
      message: `Purchased ${params.contractType} on ${params.symbol} for ${buy.buy_price} ${params.currency} (Contract #${contractIdStr}).`,
      metadata: {
        contractId: contractIdStr,
        derivAccountId: params.derivAccountId,
        accountType: session.accountType,
        isAutomated: Boolean(params.isAutomated),
      },
    });

    return { buy, recordId: record.id };
  }

  async sellContract(
    userId: string,
    derivAccountId: string,
    contractId: number,
    price = 0
  ): Promise<{ sold_for: number; balance_after: number; transaction_id: number }> {
    const session = await this.getAccountSession(userId, derivAccountId);
    const resp = await session.client.request<{
      sell?: { sold_for: number; balance_after: number; transaction_id: number };
    }>({
      sell: contractId,
      price,
    });
    if (!resp.sell) {
      throw new Error("Deriv API sell request failed");
    }

    await prisma.derivAccount.update({
      where: { userId_derivAccountId: { userId, derivAccountId } },
      data: { balance: resp.sell.balance_after, lastSyncedAt: new Date() },
    });

    return resp.sell;
  }

  async getBalance(userId: string, derivAccountId: string) {
    const session = await this.getAccountSession(userId, derivAccountId);
    const resp = await session.client.request<{
      balance?: { balance: number; currency: string; loginid: string };
    }>({ balance: 1 });
    if (!resp.balance) throw new Error("Failed to retrieve Deriv balance");
    await prisma.derivAccount.update({
      where: { userId_derivAccountId: { userId, derivAccountId } },
      data: { balance: resp.balance.balance, lastSyncedAt: new Date() },
    });
    return resp.balance;
  }

  async getPortfolio(userId: string, derivAccountId: string) {
    const session = await this.getAccountSession(userId, derivAccountId);
    const resp = await session.client.request<{
      portfolio?: { contracts: Record<string, unknown>[] };
    }>({ portfolio: 1 });
    const contracts = resp.portfolio?.contracts || [];

    // Fetch live open contract details for each open position
    const detailed: DerivOpenContract[] = [];
    for (const c of contracts) {
      const cid = Number(c.contract_id);
      if (!cid) continue;
      session.subscribedContracts.add(cid);
      try {
        const pocResp = await session.client.request<{
          proposal_open_contract?: DerivOpenContract;
        }>({
          proposal_open_contract: 1,
          contract_id: cid,
          subscribe: 1,
        });
        if (pocResp.proposal_open_contract) {
          detailed.push(pocResp.proposal_open_contract);
        }
      } catch {
        // Fallback to summary entry
      }
    }
    return { contracts, detailed };
  }

  async getProfitTable(
    userId: string,
    derivAccountId: string,
    limit = 50,
    offset = 0
  ): Promise<{ count: number; transactions: DerivProfitTableTx[] }> {
    const session = await this.getAccountSession(userId, derivAccountId);
    const resp = await session.client.request<{
      profit_table?: { count: number; transactions: DerivProfitTableTx[] };
    }>({
      profit_table: 1,
      description: 1,
      limit: Math.min(100, Math.max(1, limit)),
      offset: Math.max(0, offset),
    });
    const pt = resp.profit_table || { count: 0, transactions: [] };

    // Upsert settled records into PostgreSQL scoped strictly to this derivAccountId
    for (const tx of pt.transactions) {
      const profit = Number((tx.sell_price - tx.buy_price).toFixed(4));
      const status =
        profit > 0
          ? ContractStatus.WON
          : profit < 0
          ? ContractStatus.LOST
          : ContractStatus.SOLD;
      await prisma.contractRecord
        .upsert({
          where: {
            userId_derivAccountId_contractId: {
              userId,
              derivAccountId,
              contractId: String(tx.contract_id),
            },
          },
          create: {
            userId,
            derivAccountId,
            accountType: session.accountType,
            contractId: String(tx.contract_id),
            transactionId: String(tx.transaction_id),
            symbol: tx.underlying_symbol || "UNKNOWN",
            contractType: tx.contract_type || "OPTION",
            currency: "USD",
            stake: tx.buy_price,
            buyPrice: tx.buy_price,
            payout: tx.payout,
            sellPrice: tx.sell_price,
            profit,
            status,
            longcode: tx.longcode || null,
            shortcode: tx.shortcode || null,
            purchaseTime: tx.purchase_time ? new Date(tx.purchase_time * 1000) : null,
            sellTime: tx.sell_time ? new Date(tx.sell_time * 1000) : null,
          },
          update: {
            sellPrice: tx.sell_price,
            profit,
            status,
            sellTime: tx.sell_time ? new Date(tx.sell_time * 1000) : null,
          },
        })
        .catch(() => {});
    }

    return pt;
  }

  async getStatement(
    userId: string,
    derivAccountId: string,
    limit = 50,
    offset = 0
  ): Promise<{ count: number; transactions: DerivStatementTx[] }> {
    const session = await this.getAccountSession(userId, derivAccountId);
    const resp = await session.client.request<{
      statement?: { count: number; transactions: DerivStatementTx[] };
    }>({
      statement: 1,
      description: 1,
      limit: Math.min(100, Math.max(1, limit)),
      offset: Math.max(0, offset),
    });
    const st = resp.statement || { count: 0, transactions: [] };

    const account = await prisma.derivAccount.findUnique({
      where: { userId_derivAccountId: { userId, derivAccountId } },
    });

    for (const tx of st.transactions) {
      await prisma.transactionRecord
        .upsert({
          where: {
            userId_derivAccountId_derivTransactionId: {
              userId,
              derivAccountId,
              derivTransactionId: String(tx.transaction_id),
            },
          },
          create: {
            userId,
            derivAccountId,
            accountType: session.accountType,
            derivTransactionId: String(tx.transaction_id),
            contractId: tx.contract_id ? String(tx.contract_id) : null,
            actionType: tx.action_type,
            amount: tx.amount,
            balanceAfter: tx.balance_after,
            currency: account?.currency || "USD",
            longcode: tx.longcode || null,
            shortcode: tx.shortcode || null,
            transactionTime: new Date(tx.transaction_time * 1000),
          },
          update: {},
        })
        .catch(() => {});
    }

    return st;
  }

  async syncUserAccountsFromRest(userId: string, connectionId: string) {
    const conn = await prisma.derivConnection.findUnique({
      where: { id: connectionId },
    });
    if (!conn || conn.userId !== userId) {
      throw new Error("Connection not found");
    }
    const token = decryptSecret({
      ciphertext: conn.encryptedToken,
      iv: conn.tokenIv,
      authTag: conn.tokenAuthTag,
    });
    const appId =
      conn.encryptedAppId && conn.appIdIv && conn.appIdAuthTag
        ? decryptSecret({
            ciphertext: conn.encryptedAppId,
            iv: conn.appIdIv,
            authTag: conn.appIdAuthTag,
          })
        : null;

    const restAccounts = await getDerivAccounts({
      authMethod: conn.authMethod,
      token,
      appId,
    });

    const existingActive = await prisma.derivAccount.findFirst({
      where: { userId, isActive: true },
    });

    const synced = [];
    for (let i = 0; i < restAccounts.length; i++) {
      const a = restAccounts[i];
      const accountType = a.account_type === "real" ? AccountType.REAL : AccountType.DEMO;
      const shouldBeActive =
        !existingActive &&
        (accountType === AccountType.DEMO || i === restAccounts.length - 1);

      const rec = await prisma.derivAccount.upsert({
        where: {
          userId_derivAccountId: {
            userId,
            derivAccountId: a.account_id,
          },
        },
        create: {
          userId,
          connectionId,
          derivAccountId: a.account_id,
          accountType,
          currency: a.currency || "USD",
          balance: Number(a.balance || 0),
          status: a.status || "active",
          group: a.group || null,
          isActive: shouldBeActive,
          lastSyncedAt: new Date(),
        },
        update: {
          connectionId,
          currency: a.currency || "USD",
          balance: Number(a.balance || 0),
          status: a.status || "active",
          group: a.group || null,
          lastSyncedAt: new Date(),
        },
      });
      synced.push(rec);
    }

    // Ensure at least one account is active (preferring DEMO for safety on initial connect)
    const activeCheck = await prisma.derivAccount.findFirst({
      where: { userId, isActive: true },
    });
    if (!activeCheck && synced.length > 0) {
      const demoAcc = synced.find((s) => s.accountType === AccountType.DEMO) || synced[0];
      await prisma.derivAccount.update({
        where: { id: demoAcc.id },
        data: { isActive: true },
      });
    }

    await prisma.derivConnection.update({
      where: { id: connectionId },
      data: { status: "CONNECTED", lastVerifiedAt: new Date(), lastError: null },
    });

    return prisma.derivAccount.findMany({
      where: { userId },
      orderBy: [{ accountType: "asc" }, { derivAccountId: "asc" }],
    });
  }

  disconnectUserConnections(userId: string) {
    for (const [key, session] of this.accountSessions.entries()) {
      if (session.userId === userId) {
        session.client.close();
        this.accountSessions.delete(key);
      }
    }
  }

  getHealthSnapshot() {
    return {
      publicWsStatus: this.publicClient.getStatus(),
      publicWsLatencyMs: this.publicClient.lastPingMs,
      publicWsLastMessageAt: this.publicClient.lastMessageAt,
      activePublicTickSubscriptions: this.tickRefCounts.size,
      activeAccountSessions: this.accountSessions.size,
      cachedSymbolsCount: this.activeSymbolsCache?.data.length || 0,
    };
  }
}

const globalForDeriv = globalThis as unknown as {
  derivManager: DerivConnectionManager | undefined;
};

export const derivManager =
  globalForDeriv.derivManager ?? new DerivConnectionManager();

globalForDeriv.derivManager = derivManager;
