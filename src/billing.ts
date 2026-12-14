/**
 * `kanban billing` (alias `kanban upgrade`): the workspace's plan and, for a Free or trial workspace, how to
 * upgrade. Also looks up the one-line hint appended to a plan-limit failure. Reads only; the CLI never buys anything.
 * Billing happens in the browser, by the workspace owner, on the link printed here.
 */
import { api } from "./api.js";
import { billingInfo, billingSourceOf, formatBilling, planLimitDataOf, planLimitFailure, siteOriginOf, type BillingInfo, type PlanLimitFields, type Utm } from "./upgrade.js";
import { CommandError } from "./agents.js";

export interface BillingClient {
  query(ref: unknown, args: Record<string, unknown>): Promise<unknown>;
}
/** The product site the upgrade link points at; a direct backend host (*.convex.cloud, *.convex.site) is never a site. */
const siteOrigin = (site: string | undefined) => siteOriginOf(/\.convex\.(cloud|site)(:|\/|$)/.test(site ?? "") ? undefined : site);

async function load(client: BillingClient, slug: string, site: string | undefined, withUsage: boolean, utm: Utm): Promise<BillingInfo> {
  const workspace = (await client.query(api.organizations.getBySlug, { slug })) as { id: string; slug: string; role: string } | null;
  if (!workspace) throw new CommandError(`Workspace ${slug} not found or unavailable`, 3);
  const args = { organizationId: workspace.id };
  const billing = (await client.query(api.billing.getWorkspaceBilling, args)) as { source: "free" | "trial" | "subscription" | "complimentary"; canManageBilling: boolean };
  const source = billingSourceOf(billing.source);
  const status = withUsage && (source === "free" || source === "trial")
    ? (await client.query(api.billing.workspaceStatus, args)) as { trialDaysLeft: number | null; usage: never; limits: never }
    : null;
  return billingInfo({
    workspace: workspace.slug, source, isOwner: billing.canManageBilling && workspace.role === "owner",
    trialDaysLeft: status?.trialDaysLeft ?? null, siteOrigin: siteOrigin(site), utm,
    ...(status && source === "free" ? { usage: status.usage, limits: status.limits } : {}),
  });
}

export async function runBilling(input: { client: BillingClient; slug: string | undefined; site: string | undefined }): Promise<{ data: BillingInfo; human: string }> {
  if (!input.slug) throw new CommandError("No workspace. Pass --workspace SLUG or set KANBAN_WORKSPACE.", 2);
  const data = await load(input.client, input.slug, input.site, true, { medium: "billing", channel: "shell" });
  return { data, human: formatBilling(data) };
}

/** For a plan-limit error: its machine fields and the one hint line. Null for any other error. Never throws. */
export async function planLimitFailureFor(client: BillingClient, slug: string | undefined, site: string | undefined, error: unknown): Promise<{ fields: PlanLimitFields; message: string; hint: string | null } | null> {
  const data = planLimitDataOf(error);
  if (!data) return null;
  let info: BillingInfo | null = null;
  if (slug) {
    try { info = await load(client, slug, site, false, { medium: "plan_limit", campaign: data.metric, channel: "shell" }); } catch { /* the limit is reported without plan details */ }
  }
  return planLimitFailure(data, info);
}
