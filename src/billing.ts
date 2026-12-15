/**
 * `kanban billing`: the workspace's plan and, for a Free or trial workspace, how to upgrade (`kanban upgrade`).
 * Also looks up the one-line hint appended to a plan-limit failure. Reads only; payment happens on Stripe's page.
 */
import { api } from "./api.js";
import { billingInfo, billingSourceOf, formatBilling, planLimitDataOf, planLimitFailure, siteOriginOf, type BillingInfo, type PlanLimitFields, type Utm } from "./upgrade.js";
import { CommandError } from "./agents.js";

export interface BillingClient {
  query(ref: unknown, args: Record<string, unknown>): Promise<unknown>;
}
/** The product site the upgrade link points at; a direct backend host (*.convex.cloud, *.convex.site) is never a site. */
const siteOrigin = (site: string | undefined) => siteOriginOf(/\.convex\.(cloud|site)(:|\/|$)/.test(site ?? "") ? undefined : site);

/** The workspace id (for the checkout) and the plan view. Tenant isolation: a workspace the caller is not in reads as not found. */
export async function loadBilling(client: BillingClient, slug: string, site: string | undefined, withUsage: boolean, utm: Utm): Promise<{ organizationId: string; info: BillingInfo }> {
  const workspace = (await client.query(api.organizations.getBySlug, { slug })) as { id: string; slug: string; role: string } | null;
  if (!workspace) throw new CommandError(`Workspace ${slug} not found or unavailable`, 3);
  const args = { organizationId: workspace.id };
  const billing = (await client.query(api.billing.getWorkspaceBilling, args)) as { source: "free" | "trial" | "subscription" | "complimentary"; canManageBilling: boolean };
  const source = billingSourceOf(billing.source);
  const status = withUsage && (source === "free" || source === "trial")
    ? (await client.query(api.billing.workspaceStatus, args)) as { trialDaysLeft: number | null; usage: never; limits: never }
    : null;
  const info = billingInfo({
    workspace: workspace.slug, source, isOwner: billing.canManageBilling && workspace.role === "owner",
    trialDaysLeft: status?.trialDaysLeft ?? null, siteOrigin: siteOrigin(site), utm,
    ...(status && source === "free" ? { usage: status.usage, limits: status.limits } : {}),
  });
  return { organizationId: workspace.id, info };
}

export async function runBilling(input: { client: BillingClient; slug: string | undefined; site: string | undefined }): Promise<{ data: BillingInfo; human: string }> {
  if (!input.slug) throw new CommandError("No workspace. Pass --workspace SLUG or set KANBAN_WORKSPACE.", 2);
  const { info: data } = await loadBilling(input.client, input.slug, input.site, true, { medium: "billing", channel: "shell" });
  return { data, human: formatBilling(data) };
}

/** For a plan-limit error: its machine fields and the one hint line. Null for any other error. Never throws. */
export async function planLimitFailureFor(client: BillingClient, slug: string | undefined, site: string | undefined, error: unknown): Promise<{ fields: PlanLimitFields; message: string; hint: string | null } | null> {
  const data = planLimitDataOf(error);
  if (!data) return null;
  let info: BillingInfo | null = null;
  if (slug) {
    try { info = (await loadBilling(client, slug, site, false, { medium: "plan_limit", campaign: data.metric, channel: "shell" })).info; } catch { /* the limit is reported without plan details */ }
  }
  return planLimitFailure(data, info);
}
