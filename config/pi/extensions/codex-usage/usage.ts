export interface UsageWindow {
  usedPercent: number;
  remainingPercent: number;
  windowSeconds: number;
  resetsAt: number;
}

export interface CodexUsage {
  planType?: string;
  primary: UsageWindow;
  secondary?: UsageWindow;
}

interface UsageResponseWindow {
  used_percent?: unknown;
  limit_window_seconds?: unknown;
  reset_at?: unknown;
}

const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseWindow(value: unknown): UsageWindow | undefined {
  const input = record(value) as UsageResponseWindow | undefined;
  const used = finiteNumber(input?.used_percent);
  const windowSeconds = finiteNumber(input?.limit_window_seconds);
  const resetsAt = finiteNumber(input?.reset_at);
  if (used === undefined || windowSeconds === undefined || resetsAt === undefined || windowSeconds <= 0)
    return undefined;
  const usedPercent = Math.min(100, Math.max(0, used));
  return {
    usedPercent,
    remainingPercent: 100 - usedPercent,
    windowSeconds,
    resetsAt,
  };
}

export function parseCodexUsage(value: unknown): CodexUsage {
  const root = record(value);
  const limits = record(root?.rate_limit);
  const primary = parseWindow(limits?.primary_window);
  const secondary = parseWindow(limits?.secondary_window);
  if (!primary) throw new Error("Codex usage response did not contain a primary limit window");
  return {
    planType: typeof root?.plan_type === "string" ? root.plan_type : undefined,
    primary,
    secondary,
  };
}

export function extractAccountId(token: string): string {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Codex access token is not a JWT");
  try {
    const payload = record(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")));
    const auth = record(payload?.["https://api.openai.com/auth"]);
    const accountId = auth?.chatgpt_account_id;
    if (typeof accountId !== "string" || accountId.length === 0)
      throw new Error("missing account ID");
    return accountId;
  } catch {
    throw new Error("Codex access token does not contain an account ID");
  }
}

export async function fetchCodexUsage(
  token: string,
  accountId: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<CodexUsage> {
  const response = await fetchImpl(USAGE_URL, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      "chatgpt-account-id": accountId,
    },
    signal,
  });
  if (!response.ok) throw new Error(`Codex usage request failed with HTTP ${response.status}`);
  return parseCodexUsage(await response.json());
}

function windowLabel(seconds: number): string {
  if (seconds % 86400 === 0) return `${seconds / 86400}d`;
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  return `${Math.round(seconds / 60)}m`;
}

function percent(value: number): string {
  return `${Math.round(value)}%`;
}

function remainingTime(resetsAt: number, nowSeconds: number): string {
  const seconds = Math.max(0, Math.round(resetsAt - nowSeconds));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds % 86400 / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function formatUsageDetails(usage: CodexUsage, now = Date.now()): string {
  const windows = [usage.primary, usage.secondary].filter((item): item is UsageWindow => item !== undefined);
  const plan = usage.planType ? ` (${usage.planType})` : "";
  return `Codex usage left${plan}: ${windows.map(item =>
    `${windowLabel(item.windowSeconds)} ${percent(item.remainingPercent)}, resets in ${remainingTime(item.resetsAt, now / 1000)}`
  ).join(" · ")}`;
}
