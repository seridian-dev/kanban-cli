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
/** Stripe prices for the two Pro products. Keep equal to FOUNDING_BETA.priceCents (guarded by a test) until the founding offer ends. */
export const PRO_PRICES = { monthly: "$5/month", annual: "$48/year" } as const;
export const DEFAULT_SITE_ORIGIN = "https://kanban.seridian.dev";

export type BillingSource = "free" | "trial" | "pro" | "complimentary";

/** The backend's `source` ("subscription" when a paid subscription is active) as the stable CLI value. */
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

/** Attribution for an upgrade link. Values are reduced to [a-z0-9_], so nothing identifying can ride in the query. */
export interface Utm { medium: "billing" | "plan_limit"; campaign?: string; channel: "shell" | "mcp" }

const clean = (value: string) => value.toLowerCase().replace(/[^a-z0-9_]/g, "");

export function upgradeUrl(siteOrigin: string, slug: string, utm?: Utm): string {
  const base = `${siteOriginOf(siteOrigin)}/w/${encodeURIComponent(slug)}/settings/billing`;
  if (!utm) return base;
  const query = [`utm_source=cli`, `utm_medium=${clean(utm.medium)}`, ...(utm.campaign ? [`utm_campaign=${clean(utm.campaign)}`] : []), `channel=${clean(utm.channel)}`];
  return `${base}?${query.join("&")}`;
}

export interface BillingLimits { projects: number; members: number; openItemsPerProject: number; connectedRepos: number }
export interface BillingUsage { projects: number; members: number; openItemsMax: number; connectedRepos: number }

export interface BillingInput {
  workspace: string;
  source: BillingSource;
  trialDaysLeft?: number | null;
  isOwner: boolean;
  siteOrigin?: string;
  utm?: Utm;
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
  /** Owner who can buy: the command and the agent tool that start a checkout. Null for everyone else. */
  next_action: { cli: string; mcp_tool: string } | null;
  limits: BillingLimits | null;
  usage: BillingUsage | null;
  message_for_user: string;
}

/** What an owner who can purchase should do next; the same wording in `kanban billing` and in plan_limit errors. */
export const NEXT_ACTION = { cli: "kanban upgrade", mcp_tool: "kanban_checkout" } as const;

const PRICE_TEXT = `${PRO_PRICES.monthly} or ${PRO_PRICES.annual}`;

export function billingInfo(input: BillingInput): BillingInfo {
  const { workspace, source, isOwner } = input;
  const upsell = source === "free" || source === "trial";
  const canPurchase = upsell && isOwner;
  const url = canPurchase ? upgradeUrl(input.siteOrigin ?? DEFAULT_SITE_ORIGIN, workspace, input.utm) : null;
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
    next_action: canPurchase ? { ...NEXT_ACTION } : null,
    limits: free ? input.limits ?? null : null,
    usage: free ? input.usage ?? null : null,
    message_for_user: message,
  };
}

export function formatBilling(info: BillingInfo): string {
  const lines = [`Workspace ${info.workspace}`, info.message_for_user];
  if (info.next_action) lines.push(`Run ${info.next_action.cli} to buy it here.`);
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

const METRIC_LABELS: Readonly<Record<string, string>> = {
  projects: "projects", members: "members", workspaces: "workspaces", activeItemsPerProject: "open items per project", connectedRepos: "connected repos",
  automationRules: "automation rules", agentTokens: "agent tokens", savedViews: "saved views", privateProjects: "private projects",
};

/** Stable machine fields of a plan-limit refusal; identical in CLI --json and MCP tool errors. `upgrade_url` is omitted for non-owners. */
export interface PlanLimitFields {
  code: "plan_limit";
  limit: string;
  current: number;
  max: number;
  plan: "free" | "pro" | null;
  retryable: false;
  required_role: "owner";
  can_purchase: boolean;
  upgrade_url?: string;
  next_action?: { cli: string; mcp_tool: string };
  prices: { monthly: string; annual: string } | null;
  message_for_user: string;
}

/**
 * The fields, the plain error message (names the limit), and the single hint line for a plan-limit refusal.
 * `info` is null when the plan could not be looked up: the code stays stable and the hint points at `kanban billing`.
 */
export function planLimitFailure(data: PlanLimitData, info: BillingInfo | null): { fields: PlanLimitFields; message: string; hint: string | null } {
  const noun = METRIC_LABELS[data.metric] ?? data.metric;
  const message = `${info?.plan === "pro" ? "Plan" : "Free plan"} limit reached: ${data.limit} ${noun} (${data.used} in use).`;
  const common = { code: "plan_limit" as const, limit: data.metric, current: data.used, max: data.limit, retryable: false as const, required_role: "owner" as const };
  const upsell = info !== null && info.plan === "free";
  const tail = !info ? "Run kanban billing for plan options."
    : !upsell ? ""
    : info.can_purchase ? `Upgrade to ${PRO_NAME} (${PRICE_TEXT}): ${info.upgrade_url}`
    : `Ask the workspace owner to upgrade to ${PRO_NAME} (${PRICE_TEXT}).`;
  const fields: PlanLimitFields = {
    ...common,
    plan: info?.plan ?? null,
    can_purchase: info?.can_purchase ?? false,
    ...(info?.can_purchase && info.upgrade_url ? { upgrade_url: info.upgrade_url, next_action: { ...NEXT_ACTION } } : {}),
    prices: upsell ? { ...PRO_PRICES } : null,
    message_for_user: tail ? `${message} ${tail}` : message,
  };
  const hint = !info ? "Run kanban billing for plan options."
    : !upsell ? null
    : info.can_purchase ? `Upgrade to ${PRO_NAME}: ${NEXT_ACTION.cli} (or ${info.upgrade_url})`
    : "Ask the workspace owner to upgrade (kanban billing).";
  return { fields, message, hint };
}

/** What the CLI writes to stderr for a plan-limit failure. JSON mode is one object and never any prose; the hint line is human mode only. */
export function planLimitCliOutput(failure: { fields: PlanLimitFields; message: string; hint: string | null }, opts: { json: boolean; quiet: boolean }): string {
  if (opts.json) return JSON.stringify({ error: failure.message, ...failure.fields, exit_code: 1 });
  return `error: ${failure.message}${failure.hint && !opts.quiet ? `\n${failure.hint}` : ""}`;
}

// ------------------------------------------------------------------ checkout (kanban upgrade, kanban_checkout)

export const CHANNELS = ["web", "shell", "mcp"] as const;
export type Channel = (typeof CHANNELS)[number];
/** The plan-limit metrics: the only campaigns a checkout may carry. */
export const CAMPAIGNS: readonly string[] = Object.keys(METRIC_LABELS);

export const channelOf = (raw: unknown): Channel | null => (typeof raw === "string" && (CHANNELS as readonly string[]).includes(raw) ? (raw as Channel) : null);
export const campaignOf = (raw: unknown): string | null => (typeof raw === "string" && CAMPAIGNS.includes(raw) ? raw : null);

export interface Attribution { channel: Channel; campaign?: string }

/** The only attribution keys that reach Stripe's checkout metadata. Throws on anything outside the allow-list. */
export function attributionMetadata(channel: Channel, campaign?: string): Record<string, string> {
  if (!channelOf(channel)) throw new Error("Unknown checkout channel");
  if (campaign !== undefined && !campaignOf(campaign)) throw new Error("Unknown checkout campaign");
  return { attr_channel: channel, ...(campaign !== undefined ? { attr_campaign: campaign } : {}) };
}

/** Reads attr_channel / attr_campaign back from webhook metadata through the same allow-list; null without a valid channel. */
export function attributionOf(metadata: unknown): Attribution | null {
  if (!metadata || typeof metadata !== "object") return null;
  const m = metadata as Record<string, unknown>;
  const channel = channelOf(m.attr_channel);
  if (!channel) return null;
  const campaign = campaignOf(m.attr_campaign);
  return campaign ? { channel, campaign } : { channel };
}

/** https on exactly `host`, with no credentials or port; otherwise null. Provider links are the only URLs that leave the backend. */
function httpsUrlOnHost(raw: unknown, host: string): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hostname !== host) return null;
    return url.href;
  } catch { return null; }
}

/** The checkout URL Stripe returned, or null unless it is https on checkout.stripe.com. */
export const stripeCheckoutUrlOf = (raw: unknown): string | null => httpsUrlOnHost(raw, "checkout.stripe.com");

/** The billing portal URL Stripe returned, or null unless it is https on billing.stripe.com. */
export const stripePortalUrlOf = (raw: unknown): string | null => httpsUrlOnHost(raw, "billing.stripe.com");

export type CheckoutInterval = "monthly" | "annual";
const UNIT = { monthly: "month", annual: "year" } as const;

/** The price text for an interval; Stripe's own amount wins when it gave one in USD. */
export function checkoutPrice(interval: CheckoutInterval, provider?: { amountCents?: number; currency?: string }): string {
  if (provider && Number.isInteger(provider.amountCents) && provider.amountCents! >= 0 && provider.currency?.toLowerCase() === "usd") {
    const dollars = provider.amountCents! / 100;
    return `$${Number.isInteger(dollars) ? dollars : dollars.toFixed(2)}/${UNIT[interval]}`;
  }
  return PRO_PRICES[interval];
}

export interface CheckoutInfo {
  workspace: string;
  plan: "free" | "pro";
  interval: CheckoutInterval;
  price: string | null;
  checkout_url: string | null;
  expires_at?: string;
  can_purchase: boolean;
  message_for_user: string;
}

export function checkoutInfo(input: {
  workspace: string; source: BillingSource; canPurchase: boolean; interval: CheckoutInterval;
  url?: string; expiresAt?: string; amountCents?: number; currency?: string;
}): CheckoutInfo {
  const { workspace, source, interval } = input;
  const plan = source === "free" ? "free" : "pro";
  const refuse = (message: string): CheckoutInfo => ({ workspace, plan, interval, price: null, checkout_url: null, can_purchase: false, message_for_user: message });
  if (source === "pro") return refuse(`${PRO_NAME} is already active.`);
  if (source === "complimentary") return refuse(`${PRO_NAME} is included for this workspace.`);
  if (!input.canPurchase || !input.url) return refuse(`Ask the workspace owner to upgrade to ${PRO_NAME} (${PRICE_TEXT}).`);
  const price = checkoutPrice(interval, input);
  return {
    workspace, plan, interval, price, checkout_url: input.url, ...(input.expiresAt ? { expires_at: input.expiresAt } : {}),
    can_purchase: true, message_for_user: `${PRO_NAME}, ${interval}, ${price}. Pay on Stripe: ${input.url}`,
  };
}

/** The terminal text for a checkout: what is being bought, the link, and the other option. */
export function formatCheckout(info: CheckoutInfo, opts: { hint?: boolean } = {}): string {
  if (!info.checkout_url) return info.message_for_user;
  const other = info.interval === "monthly" ? `Annual is ${PRO_PRICES.annual}: kanban upgrade --annual` : `Monthly is ${PRO_PRICES.monthly}: kanban upgrade --monthly`;
  return [`${PRO_NAME}, ${info.interval}, ${info.price}.`, info.checkout_url, other, ...(opts.hint ? ["Pay on Stripe, then run kanban billing to check."] : [])].join("\n");
}

/** The confirmation once the subscription is live; `interval` is the backend's month or year. */
export function activeLine(interval: "month" | "year" | null): string {
  if (!interval) return `${PRO_NAME} is active.`;
  const name = interval === "month" ? "monthly" : "annual";
  return `${PRO_NAME} is active. ${name[0].toUpperCase()}${name.slice(1)}, ${PRO_PRICES[name]}.`;
}
