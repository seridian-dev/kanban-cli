/**
 * Verbatim copy of convex/lib/upgrade.ts in the Kanban app repo. Change both together.
 *
 * Upgrade path for the CLI and agents: one pure module, no imports, so the in-repo CLI, the published
 * kanban-cli (a verbatim copy) and the MCP handlers all print the same plan, prices and link.
 *
 * The URL is built from a configured site origin and the workspace slug the server returned. Nothing a
 * caller typed, no token and no email can end up in it. Pro and complimentary workspaces get no upsell.
 */

export const PRO_NAME = "Seridian Kanban Pro";
/** Polar prices for the two Pro products. Keep equal to FOUNDING_BETA.priceCents (guarded by a test) until the founding offer ends. */
export const PRO_PRICES = { monthly: "$5/month", annual: "$48/year" } as const;
export const DEFAULT_SITE_ORIGIN = "https://kanban.seridian.dev";

export type BillingSource = "free" | "trial" | "pro" | "complimentary";

/** The backend's `source` ("subscription" when a paid Polar subscription is active) as the stable CLI value. */
export function billingSourceOf(source: "free" | "trial" | "subscription" | "complimentary"): BillingSource {
  return source === "subscription" ? "pro" : source;
}

/** https, or http on loopback, reduced to its origin. Anything else falls back to production. */
export function siteOriginOf(raw: string | undefined): string {
  try {
    const url = new URL(raw ?? "");
    const loopback = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.protocol === "https:" || loopback) return url.origin;
  } catch { /* fall through */ }
  return DEFAULT_SITE_ORIGIN;
}

export function upgradeUrl(siteOrigin: string, slug: string): string {
  return `${siteOriginOf(siteOrigin)}/w/${encodeURIComponent(slug)}/settings/billing`;
}

export interface BillingLimits { projects: number; members: number; openItemsPerProject: number; connectedRepos: number }
export interface BillingUsage { projects: number; members: number; openItemsMax: number; connectedRepos: number }

export interface BillingInput {
  workspace: string;
  source: BillingSource;
  trialDaysLeft?: number | null;
  isOwner: boolean;
  siteOrigin?: string;
  limits?: BillingLimits;
  usage?: BillingUsage;
}

export interface BillingInfo {
  workspace: string;
  plan: "free" | "pro";
  source: BillingSource;
  trial_days_left: number | null;
  can_purchase: boolean;
  prices: { monthly: string; annual: string } | null;
  upgrade_url: string | null;
  limits: BillingLimits | null;
  usage: BillingUsage | null;
  message_for_user: string;
}

const PRICE_TEXT = `${PRO_PRICES.monthly} or ${PRO_PRICES.annual}`;

export function billingInfo(input: BillingInput): BillingInfo {
  const { workspace, source, isOwner } = input;
  const upsell = source === "free" || source === "trial";
  const canPurchase = upsell && isOwner;
  const url = canPurchase ? upgradeUrl(input.siteOrigin ?? DEFAULT_SITE_ORIGIN, workspace) : null;
  const days = source === "trial" && typeof input.trialDaysLeft === "number" ? input.trialDaysLeft : null;
  let message: string;
  if (source === "free") {
    message = canPurchase
      ? `Free plan. Upgrade to ${PRO_NAME} (${PRICE_TEXT}): ${url}`
      : `Free plan. Ask the workspace owner to upgrade to ${PRO_NAME} (${PRICE_TEXT}).`;
  } else if (source === "trial") {
    const head = `${PRO_NAME} trial${days === null ? "" : `, ${days} ${days === 1 ? "day" : "days"} left`}.`;
    message = canPurchase ? `${head} Subscribe (${PRICE_TEXT}): ${url}` : `${head} Ask the workspace owner to subscribe.`;
  } else {
    message = source === "pro" ? `${PRO_NAME} is active.` : `${PRO_NAME} is included for this workspace.`;
  }
  const free = source === "free";
  return {
    workspace,
    plan: source === "free" ? "free" : "pro",
    source,
    trial_days_left: days,
    can_purchase: canPurchase,
    prices: upsell ? { ...PRO_PRICES } : null,
    upgrade_url: url,
    limits: free ? input.limits ?? null : null,
    usage: free ? input.usage ?? null : null,
    message_for_user: message,
  };
}

export function formatBilling(info: BillingInfo): string {
  const lines = [`Workspace ${info.workspace}`, info.message_for_user];
  if (info.limits && info.usage) {
    const { limits: l, usage: u } = info;
    lines.push(`Projects ${u.projects}/${l.projects}, members ${u.members}/${l.members}, repos ${u.connectedRepos}/${l.connectedRepos}, open items ${u.openItemsMax}/${l.openItemsPerProject}`);
  }
  return lines.join("\n");
}

export interface PlanLimitData { message: string; metric: string; limit: number; used: number }

/** The server's structured PLAN_LIMIT ConvexError data (convex/lib/planLimit.ts), or null for any other error. */
export function planLimitDataOf(error: unknown): PlanLimitData | null {
  const data = error && typeof error === "object" ? (error as { data?: unknown }).data : undefined;
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.code !== "PLAN_LIMIT") return null;
  return {
    message: typeof d.message === "string" ? d.message : "A plan limit was reached.",
    metric: typeof d.metric === "string" ? d.metric : "unknown",
    limit: typeof d.limit === "number" ? d.limit : 0,
    used: typeof d.used === "number" ? d.used : 0,
  };
}

export interface UpgradeBlock { can_purchase: boolean; prices: { monthly: string; annual: string } | null; upgrade_url: string | null; message_for_user: string }
export interface PlanLimitFields {
  error_code: "plan_limit";
  limit: { metric: string; limit: number; used: number };
  upgrade: UpgradeBlock | null;
}

/**
 * The machine fields and the single human hint for a plan-limit refusal. `info` is null when the plan could
 * not be looked up: the code stays stable and the hint points at `kanban billing`.
 */
export function planLimitFailure(data: PlanLimitData, info: BillingInfo | null): { fields: PlanLimitFields; hint: string | null } {
  const limit = { metric: data.metric, limit: data.limit, used: data.used };
  if (!info) return { fields: { error_code: "plan_limit", limit, upgrade: null }, hint: "Run kanban billing for plan options." };
  if (info.source === "pro" || info.source === "complimentary") return { fields: { error_code: "plan_limit", limit, upgrade: null }, hint: null };
  const blocked = `Blocked: ${data.message}`;
  const upgrade: UpgradeBlock = {
    can_purchase: info.can_purchase,
    prices: info.prices,
    upgrade_url: info.upgrade_url,
    message_for_user: `${blocked} ${info.message_for_user.replace(/^Free plan\. /, "")}`,
  };
  const hint = info.can_purchase ? `Upgrade to ${PRO_NAME}: ${info.upgrade_url}` : "Ask the workspace owner to upgrade (kanban billing).";
  return { fields: { error_code: "plan_limit", limit, upgrade }, hint };
}
