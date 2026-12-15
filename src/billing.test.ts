import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { getFunctionName } from "convex/server";
import { planLimitFailureFor, runBilling } from "./billing.js";
import { AGENT_HELP, FULL_HELP } from "./help.js";
import { main } from "./kanban.js";
import type { CliConvexClient } from "./client.js";

type Row = { role: "owner" | "admin" | "member"; source: "free" | "trial" | "subscription" | "complimentary"; days?: number | null; known?: boolean };

/** Fake Convex client answering the three plan reads; records every call. */
function fake(row: Row) {
  const calls: string[] = [];
  return {
    calls,
    client: {
      async query(ref: unknown, args: any) {
        const name = getFunctionName(ref as never);
        calls.push(name);
        if (name === "organizations:getBySlug") return row.known === false ? null : { id: "org1", name: "Acme", slug: args.slug, plan: "free", role: row.role };
        if (name === "billing:getWorkspaceBilling") return { organizationId: "org1", plan: row.source === "free" ? "free" : "pro", source: row.source, status: "x", interval: null, currentPeriodEnd: null, canManageBilling: row.role === "owner" };
        if (name === "billing:workspaceStatus") return { plan: "free", trialEndsAt: null, trialDaysLeft: row.days ?? null, isPaid: false, usage: { projects: 2, members: 3, openItemsMax: 12, connectedRepos: 0 }, limits: { projects: 5, members: 3, openItemsPerProject: 1000, connectedRepos: 1 } };
        throw new Error(`unexpected query ${name}`);
      },
    },
  };
}
const site = "https://kanban.seridian.dev";
const URL_ = `${site}/w/acme/settings/billing?utm_source=cli&utm_medium=billing&channel=shell`;
const LIMIT_URL = `${site}/w/acme/settings/billing?utm_source=cli&utm_medium=plan_limit&utm_campaign=members&channel=shell`;
const limitError = Object.assign(new Error("limit"), { data: { code: "PLAN_LIMIT", message: "Free includes up to 3 members.", metric: "members", limit: 3, used: 3, upgradeTo: "pro" } });

describe("kanban billing", () => {
  it("free owner: prints the plan, prices and the billing page link", async () => {
    const result = await runBilling({ client: fake({ role: "owner", source: "free" }).client, slug: "acme", site });
    assert.equal(result.human, ["Workspace acme", `Free plan. Upgrade to Seridian Kanban Pro ($5/month or $48/year): ${URL_}`, "Run kanban upgrade to buy it here.", "Projects 2/5, members 3/3, repos 0/1, open items 12/1000"].join("\n"));
    assert.equal(result.data.plan, "free");
    assert.equal(result.data.can_purchase, true);
    assert.equal(result.data.upgrade_url, URL_);
  });
  it("free member: ask the owner and never a link", async () => {
    const result = await runBilling({ client: fake({ role: "member", source: "free" }).client, slug: "acme", site });
    assert.match(result.human, /Free plan\. Ask the workspace owner to upgrade to Seridian Kanban Pro \(\$5\/month or \$48\/year\)\./);
    assert.doesNotMatch(result.human, /http/);
    assert.equal(result.data.can_purchase, false);
    assert.equal(result.data.upgrade_url, null);
  });
  it("an admin cannot purchase either", async () => {
    assert.equal((await runBilling({ client: fake({ role: "admin", source: "free" }).client, slug: "acme", site })).data.can_purchase, false);
  });
  it("trial: days left", async () => {
    const result = await runBilling({ client: fake({ role: "owner", source: "trial", days: 9 }).client, slug: "acme", site });
    assert.equal(result.human, `Workspace acme\nSeridian Kanban Pro trial, 9 days left. Subscribe ($5/month or $48/year): ${URL_}\nRun kanban upgrade to buy it here.`);
    assert.equal(result.data.plan, "pro");
    assert.equal(result.data.trial_days_left, 9);
  });
  it("pro and complimentary: no link, no price, no ask", async () => {
    for (const [source, text] of [["subscription", "Seridian Kanban Pro is active."], ["complimentary", "Seridian Kanban Pro is included for this workspace."]] as const) {
      const result = await runBilling({ client: fake({ role: "owner", source }).client, slug: "acme", site });
      assert.equal(result.human, `Workspace acme\n${text}`);
      assert.equal(result.data.upgrade_url, null);
      assert.equal(result.data.prices, null);
      assert.equal(result.data.can_purchase, false);
    }
  });
  it("a workspace the caller is not a member of is reported as not found (tenant isolation)", async () => {
    const { client, calls } = fake({ role: "owner", source: "free", known: false });
    await assert.rejects(runBilling({ client, slug: "other-org", site }), { code: 3 });
    assert.deepEqual(calls, ["organizations:getBySlug"]);
  });
  it("no workspace to ask about is a usage error", async () => {
    await assert.rejects(runBilling({ client: fake({ role: "owner", source: "free" }).client, slug: undefined, site }), { code: 2 });
  });
  it("the site origin is sanitised, and a direct backend host is never used as the site", async () => {
    const { client } = fake({ role: "owner", source: "free" });
    assert.equal((await runBilling({ client, slug: "acme", site: "https://staging.example.com/x?token=abc" })).data.upgrade_url, "https://staging.example.com/w/acme/settings/billing?utm_source=cli&utm_medium=billing&channel=shell");
    assert.equal((await runBilling({ client, slug: "acme", site: "https://happy-otter-123.convex.cloud" })).data.upgrade_url, URL_);
  });
});

describe("plan limit hint", () => {
  it("not a plan limit: null, and nothing is read", async () => {
    const { client, calls } = fake({ role: "owner", source: "free" });
    assert.equal(await planLimitFailureFor(client, "acme", site, Object.assign(new Error("x"), { data: "Item not found" })), null);
    assert.equal(await planLimitFailureFor(client, "acme", site, new Error("boom")), null);
    assert.deepEqual(calls, []);
  });
  it("owner on Free: stable fields, an attributed link, a single hint line", async () => {
    const failure = await planLimitFailureFor(fake({ role: "owner", source: "free" }).client, "acme", site, limitError);
    assert.equal(failure?.fields.code, "plan_limit");
    assert.equal(failure?.fields.limit, "members");
    assert.equal(failure?.fields.can_purchase, true);
    assert.equal(failure?.fields.upgrade_url, LIMIT_URL);
    assert.equal(failure?.hint, `Upgrade to Seridian Kanban Pro: kanban upgrade (or ${LIMIT_URL})`);
    assert.deepEqual(failure?.fields.next_action, { cli: "kanban upgrade", mcp_tool: "kanban_checkout" });
  });
  it("member on Free: ask the owner, no upgrade_url", async () => {
    const failure = await planLimitFailureFor(fake({ role: "member", source: "free" }).client, "acme", site, limitError);
    assert.equal(failure?.hint, "Ask the workspace owner to upgrade (kanban billing).");
    assert.equal(failure?.fields.can_purchase, false);
    assert.ok(failure && !("upgrade_url" in failure.fields));
  });
  it("lookup failure or unknown workspace never hides the limit: stable code, generic hint", async () => {
    const broken = { async query(): Promise<never> { throw new Error("offline"); } };
    const cases: [any, string | undefined][] = [[broken, "acme"], [fake({ role: "owner", source: "free", known: false }).client, "acme"], [fake({ role: "owner", source: "free" }).client, undefined]];
    for (const [client, slug] of cases) {
      const failure = await planLimitFailureFor(client, slug, site, limitError);
      assert.equal(failure?.fields.code, "plan_limit");
      assert.equal(failure?.fields.limit, "members");
      assert.equal(failure?.fields.plan, null);
      assert.equal(failure?.hint, "Run kanban billing for plan options.");
    }
  });
  it("a Pro workspace gets no upsell", async () => {
    const failure = await planLimitFailureFor(fake({ role: "owner", source: "subscription" }).client, "acme", site, limitError);
    assert.equal(failure?.hint, null);
    assert.ok(failure && !("upgrade_url" in failure.fields));
  });
});

describe("help text", () => {
  it("lists the billing command and tells agents what to do on plan_limit", () => {
    assert.match(FULL_HELP, /kanban billing/);
    assert.match(AGENT_HELP, /plan_limit/);
    assert.match(AGENT_HELP, /do not retry/i);
    assert.match(AGENT_HELP, /never (?:try to )?(?:buy|purchase)/i);
    assert.doesNotMatch(AGENT_HELP, /\p{Extended_Pictographic}/u);
    assert.match(FULL_HELP + AGENT_HELP, /KANBAN_NO_UPSELL=1/);
    assert.match(FULL_HELP, /kanban upgrade \[--annual\|--monthly\] \[--json\] \[--no-wait\]/);
    assert.match(AGENT_HELP, /kanban upgrade/);
    assert.match(AGENT_HELP, /give the link[^.\n]*person/i);
    assert.match(AGENT_HELP, /never open it or pay/i);
  });
});

describe("kanban billing through the CLI", () => {
  const saved = { file: process.env.KANBAN_CONFIG_FILE, ws: process.env.KANBAN_WORKSPACE, project: process.env.KANBAN_PROJECT };
  before(async () => {
    process.env.KANBAN_CONFIG_FILE = join(await mkdtemp(join(tmpdir(), "kanban-billing-")), "config.json");
    delete process.env.KANBAN_WORKSPACE;
    delete process.env.KANBAN_PROJECT;
  });
  after(() => {
    for (const [k, v] of [["KANBAN_CONFIG_FILE", saved.file], ["KANBAN_WORKSPACE", saved.ws], ["KANBAN_PROJECT", saved.project]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  async function run(argv: string[], client: unknown): Promise<string> {
    const lines: string[] = [];
    const log = console.log;
    console.log = (...parts: unknown[]) => { lines.push(parts.map(String).join(" ")); };
    try { await main(argv, { client: client as CliConvexClient }); } finally { console.log = log; }
    return lines.join("\n");
  }
  const withDefaults = (row: Row) => {
    const base = fake(row).client;
    return { query: async (ref: unknown, args: any): Promise<unknown> => (getFunctionName(ref as never) === "preferences:getCliDefaults" ? { workspaceSlug: null, projectKey: null } : base.query(ref, args)) };
  };

  it("billing --json prints the stable object", async () => {
    const json = JSON.parse(await run(["billing", "--workspace", "acme", "--json"], withDefaults({ role: "owner", source: "free" })));
    assert.deepEqual(Object.keys(json), ["workspace", "plan", "source", "trial_days_left", "can_purchase", "prices", "upgrade_url", "next_action", "limits", "usage", "message_for_user"]);
    assert.equal(json.upgrade_url, URL_);
  });
  it("without a workspace it is a usage error", async () => {
    await assert.rejects(run(["billing"], withDefaults({ role: "owner", source: "free" })), { code: 2 });
  });
});
