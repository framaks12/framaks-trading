import { DerivAuthCredentials, DerivRestAccount } from "./types";

const DERIV_API_BASE =
  process.env.DERIV_API_BASE_URL || "https://api.derivws.com";
const DERIV_OAUTH_AUTH_URL =
  process.env.DERIV_OAUTH_AUTH_URL || "https://auth.deriv.com/oauth2/auth";
const DERIV_OAUTH_TOKEN_URL =
  process.env.DERIV_OAUTH_TOKEN_URL || "https://auth.deriv.com/oauth2/token";

export class DerivApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 500, code = "DERIV_API_ERROR") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function buildHeaders(creds: DerivAuthCredentials): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${creds.token}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (creds.authMethod === "PAT") {
    if (!creds.appId) {
      throw new DerivApiError(
        "Deriv App ID is required when authenticating with a Personal Access Token (PAT).",
        400,
        "MISSING_APP_ID"
      );
    }
    headers["Deriv-App-ID"] = creds.appId;
  }
  return headers;
}

async function derivFetch<T>(
  path: string,
  creds: DerivAuthCredentials,
  init: RequestInit = {}
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${DERIV_API_BASE}${path}`, {
      ...init,
      headers: {
        ...buildHeaders(creds),
        ...(init.headers as Record<string, string> | undefined),
      },
      signal: controller.signal,
    });

    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { message: text };
    }

    if (!res.ok) {
      const msg =
        (json?.error as { message?: string } | undefined)?.message ||
        (json?.message as string | undefined) ||
        `Deriv API returned HTTP ${res.status}`;
      const code =
        (json?.error as { code?: string } | undefined)?.code ||
        (res.status === 401
          ? "UNAUTHORIZED"
          : res.status === 403
          ? "FORBIDDEN"
          : res.status === 429
          ? "RATE_LIMITED"
          : "DERIV_HTTP_ERROR");
      throw new DerivApiError(msg, res.status, code);
    }

    return json as T;
  } catch (err) {
    if (err instanceof DerivApiError) throw err;
    if ((err as Error).name === "AbortError") {
      throw new DerivApiError(
        "Request to Deriv API timed out",
        504,
        "DERIV_TIMEOUT"
      );
    }
    throw new DerivApiError(
      (err as Error).message || "Network error communicating with Deriv API",
      502,
      "DERIV_NETWORK_ERROR"
    );
  } finally {
    clearTimeout(timeout);
  }
}

export async function getDerivAccounts(
  creds: DerivAuthCredentials
): Promise<DerivRestAccount[]> {
  const resp = await derivFetch<{ data?: DerivRestAccount[] }>(
    "/trading/v1/options/accounts",
    creds,
    { method: "GET" }
  );
  if (!Array.isArray(resp.data)) {
    throw new DerivApiError(
      "Unexpected accounts response format from Deriv API",
      502,
      "INVALID_RESPONSE"
    );
  }
  return resp.data;
}

export async function createDerivAccount(
  creds: DerivAuthCredentials,
  params: { currency: string; group?: string; account_type: "demo" | "real" }
): Promise<DerivRestAccount> {
  const resp = await derivFetch<{ data?: DerivRestAccount }>(
    "/trading/v1/options/accounts",
    creds,
    {
      method: "POST",
      body: JSON.stringify({
        currency: params.currency,
        group: params.group || "row",
        account_type: params.account_type,
      }),
    }
  );
  if (!resp.data) {
    throw new DerivApiError("Account creation response missing data", 502);
  }
  return resp.data;
}

export async function resetDerivDemoBalance(
  creds: DerivAuthCredentials,
  accountId: string
): Promise<{ balance?: string; currency?: string }> {
  const resp = await derivFetch<{
    data?: { balance?: string; currency?: string };
  }>(
    `/trading/v1/options/accounts/${encodeURIComponent(accountId)}/reset-demo-balance`,
    creds,
    { method: "POST" }
  );
  return resp.data || {};
}

export async function requestDerivWsOtp(
  creds: DerivAuthCredentials,
  accountId: string
): Promise<{ url: string; otp?: string }> {
  const resp = await derivFetch<{ data?: { url?: string; otp?: string } }>(
    `/trading/v1/options/accounts/${encodeURIComponent(accountId)}/otp`,
    creds,
    { method: "POST" }
  );
  if (!resp.data?.url) {
    throw new DerivApiError(
      "Deriv OTP endpoint did not return a WebSocket URL",
      502,
      "MISSING_OTP_URL"
    );
  }
  return { url: resp.data.url, otp: resp.data.otp };
}

export function buildDerivOAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  scopes: string;
  state: string;
  codeChallenge: string;
  prompt?: "registration";
}): string {
  const url = new URL(DERIV_OAUTH_AUTH_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", params.scopes);
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (params.prompt) {
    url.searchParams.set("prompt", params.prompt);
  }
  return url.toString();
}

export async function exchangeDerivOAuthCode(params: {
  clientId: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
}): Promise<{ access_token: string; expires_in: number; token_type: string }> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: params.clientId,
    code: params.code,
    code_verifier: params.codeVerifier,
    redirect_uri: params.redirectUri,
  });

  const res = await fetch(DERIV_OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  const data = (await res.json()) as {
    access_token?: string;
    expires_in?: number;
    token_type?: string;
    error?: string;
    error_description?: string;
  };

  if (!res.ok || !data.access_token) {
    throw new DerivApiError(
      data.error_description ||
        data.error ||
        `OAuth token exchange failed (HTTP ${res.status})`,
      res.status || 400,
      data.error || "OAUTH_EXCHANGE_FAILED"
    );
  }

  return {
    access_token: data.access_token,
    expires_in: Number(data.expires_in || 3600),
    token_type: data.token_type || "Bearer",
  };
}
