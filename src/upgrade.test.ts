import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SITE_ORIGIN, PRO_NAME, PRO_PRICES, billingInfo, billingSourceOf, formatBilling, planLimitCliOutput, planLimitDataOf, planLimitFailure, siteOriginOf, upgradeUrl } from "./upgrade.js";

const base = { workspace: "acme", isOwner: true, siteOrigin: "https://kanban.seridian.dev" } as const;
const URL_ = "https://kanban.seridian.dev/w/acme/settings/billing";
const limits = { projects: 5, members: 3, openItemsPerProject: 1000, connectedRepos: 1 };
const usage = { projects: 2, members: 3, openItemsMax: 12, connectedRepos: 0 };
const data = { code: "PLAN_LIMIT", message: "Need more than 3 people? Go Pro.", metric: "members", limit: 3, used: 3, upgradeTo: "pro" };

describe("upgrade copy and prices", () => {
  it("names the product Seridian Kanban Pro with the two Polar prices", () => {
    assert.equal(PRO_NAME, "Seridian Kanban Pro");
    assert.deepEqual(PRO_PRICES, { monthly: "$5/month", annual: "$48/year" });
  });
  it("maps the backend billing source onto free, trial, pro, complimentary", () => {
    assert.equal(billingSourceOf("subscription"), "pro");
    assert.equal(billingSourceOf("trial"), "trial");
    assert.equal(billingSourceOf("complimentary"), "complimentary");
    assert.equal(billingSourceOf("free"), "free");
  });
});

describe("upgrade url", () => {
  it("is the configured site origin plus the workspace billing route, nothing else", () => {
    assert.equal(upgradeUrl("https://kanban.seridian.dev", "acme"), URL_);
  });
  it("attribution is exactly utm_source, utm_medium, optional utm_campaign and channel, in that order", () => {
    assert.equal(upgradeUrl("https://kanban.seridian.dev", "acme", { medium: "billing", channel: "shell" }), `${URL_}?utm_source=cli&utm_medium=billing&channel=shell`);
    assert.equal(upgradeUrl("https://kanban.seridian.dev", "acme", { medium: "plan_limit", campaign: "members", channel: "mcp" }), `${URL_}?utm_source=cli&utm_medium=plan_limit&utm_campaign=members&channel=mcp`);
  });
  it("attribution values are reduced to [a-z0-9_]; nothing else can enter the query", () => {
    const url = new URL(upgradeUrl("https://kanban.seridian.dev", "acme", { medium: "plan_limit", campaign: "a@b.com&token=x y", channel: "shell" }));
    assert.deepEqual([...url.searchParams.keys()], ["utm_source", "utm_medium", "utm_campaign", "channel"]);
    assert.equal(url.searchParams.get("utm_campaign"), "abcomtokenxy");
  });
  it("encodes the slug and never carries a query, fragment or credentials", () => {
    const url = upgradeUrl("https://kanban.seridian.dev/some/path?token=abc#x", "a/b?c=d");
    assert.equal(url, "https://kanban.seridian.dev/w/a%2Fb%3Fc%3Dd/settings/billing");
    assert.equal(new URL(url).search, "");
  });
  it("site origin falls back to production for anything but https or loopback http", () => {
    for (const bad of [undefined, "", "javascript:alert(1)", "http://evil.example"]) assert.equal(siteOriginOf(bad), DEFAULT_SITE_ORIGIN);
    assert.equal(siteOriginOf("https://user:pw@staging.example.com/x?y=1"), "https://staging.example.com");
    assert.equal(siteOriginOf("http://localhost:3000/"), "http://localhost:3000");
  });
});

describe("billingInfo", () => {
  it("free owner: can purchase, gets prices and the upgrade url", () => {
    const info = billingInfo({ ...base, source: "free" });
    assert.deepEqual({ ...info, limits: null, usage: null }, {
      workspace: "acme", plan: "free", source: "free", trial_days_left: null, can_purchase: true,
      prices: { monthly: "$5/month", annual: "$48/year" }, upgrade_url: URL_, limits: null, usage: null,
      message_for_user: `Free plan. Upgrade to Seridian Kanban Pro ($5/month or $48/year): ${URL_}`,
    });
  });
  it("the billing command's link is attributed to the billing medium", () => {
    assert.equal(billingInfo({ ...base, source: "free", utm: { medium: "billing", channel: "shell" } }).upgrade_url, `${URL_}?utm_source=cli&utm_medium=billing&channel=shell`);
  });
  it("free member: cannot purchase, is told to ask the owner, and gets no link", () => {
    const info = billingInfo({ ...base, isOwner: false, source: "free" });
    assert.equal(info.can_purchase, false);
    assert.equal(info.upgrade_url, null);
    assert.equal(info.message_for_user, "Free plan. Ask the workspace owner to upgrade to Seridian Kanban Pro ($5/month or $48/year).");
    assert.ok(!JSON.stringify(info).includes("/settings/billing"));
  });
  it("trial owner and member see the days left", () => {
    const owner = billingInfo({ ...base, source: "trial", trialDaysLeft: 9 });
    assert.equal(owner.plan, "pro");
    assert.equal(owner.trial_days_left, 9);
    assert.equal(owner.message_for_user, `Seridian Kanban Pro trial, 9 days left. Subscribe ($5/month or $48/year): ${URL_}`);
    const member = billingInfo({ ...base, isOwner: false, source: "trial", trialDaysLeft: 1 });
    assert.equal(member.message_for_user, "Seridian Kanban Pro trial, 1 day left. Ask the workspace owner to subscribe.");
    assert.equal(member.upgrade_url, null);
  });
  it("pro and complimentary carry no upsell at all", () => {
    for (const source of ["pro", "complimentary"] as const) {
      const info = billingInfo({ ...base, source });
      assert.equal(info.plan, "pro");
      assert.equal(info.can_purchase, false);
      assert.equal(info.prices, null);
      assert.equal(info.upgrade_url, null);
      assert.doesNotMatch(info.message_for_user, /upgrade|\$|subscribe|https?:/i);
    }
    assert.equal(billingInfo({ ...base, source: "pro" }).message_for_user, "Seridian Kanban Pro is active.");
    assert.equal(billingInfo({ ...base, source: "complimentary" }).message_for_user, "Seridian Kanban Pro is included for this workspace.");
  });
  it("limits and usage pass through for a free workspace only", () => {
    const free = billingInfo({ ...base, source: "free", limits, usage });
    assert.deepEqual([free.limits, free.usage], [limits, usage]);
    assert.deepEqual([billingInfo({ ...base, source: "free" }).limits, billingInfo({ ...base, source: "free" }).usage], [null, null]);
    assert.deepEqual([billingInfo({ ...base, source: "pro", limits, usage }).limits, billingInfo({ ...base, source: "pro", limits, usage }).usage], [null, null]);
  });
  it("the human output is short, has no emoji, and matches the message", () => {
    const text = formatBilling(billingInfo({ ...base, source: "free", limits, usage }));
    assert.equal(text, ["Workspace acme", `Free plan. Upgrade to Seridian Kanban Pro ($5/month or $48/year): ${URL_}`, "Projects 2/5, members 3/3, repos 0/1, open items 12/1000"].join("\n"));
    assert.doesNotMatch(text, /\p{Extended_Pictographic}/u);
    assert.equal(formatBilling(billingInfo({ ...base, source: "pro" })), "Workspace acme\nSeridian Kanban Pro is active.");
  });
});

describe("plan limit failures", () => {
  const limitUrl = `${URL_}?utm_source=cli&utm_medium=plan_limit&utm_campaign=members&channel=shell`;
  const owner = () => billingInfo({ ...base, source: "free", utm: { medium: "plan_limit", campaign: "members", channel: "shell" } });
  const d = () => planLimitDataOf({ data })!;

  it("recognises the server's structured PLAN_LIMIT and nothing else", () => {
    assert.deepEqual(planLimitDataOf({ data }), { message: "Need more than 3 people? Go Pro.", metric: "members", limit: 3, used: 3 });
    for (const other of [{ data: "Item not found" }, { data: { code: "OTHER" } }, new Error("boom"), null]) assert.equal(planLimitDataOf(other), null);
  });
  it("owner: the stable fields, the limit named, an attributed link, and a one-line hint", () => {
    const failure = planLimitFailure(d(), owner());
    assert.equal(failure.message, "Free plan limit reached: 3 members (3 in use).");
    assert.deepEqual(failure.fields, {
      code: "plan_limit", limit: "members", current: 3, max: 3, plan: "free", retryable: false, required_role: "owner",
      can_purchase: true, upgrade_url: limitUrl, prices: { monthly: "$5/month", annual: "$48/year" },
      message_for_user: `Free plan limit reached: 3 members (3 in use). Upgrade to Seridian Kanban Pro ($5/month or $48/year): ${limitUrl}`,
    });
    assert.equal(failure.hint, `Upgrade to Seridian Kanban Pro: ${limitUrl}`);
  });
  it("member: no upgrade_url key at all, and the message says to ask the owner", () => {
    const failure = planLimitFailure(d(), billingInfo({ ...base, isOwner: false, source: "free" }));
    assert.ok(!("upgrade_url" in failure.fields));
    assert.equal(failure.fields.can_purchase, false);
    assert.equal(failure.fields.message_for_user, "Free plan limit reached: 3 members (3 in use). Ask the workspace owner to upgrade to Seridian Kanban Pro ($5/month or $48/year).");
    assert.equal(failure.hint, "Ask the workspace owner to upgrade (kanban billing).");
    assert.ok(!JSON.stringify(failure).includes("http"));
  });
  it("plan unknown: still the stable code and limit, the hint points at kanban billing", () => {
    const failure = planLimitFailure(d(), null);
    assert.deepEqual(failure.fields, {
      code: "plan_limit", limit: "members", current: 3, max: 3, plan: null, retryable: false, required_role: "owner", can_purchase: false, prices: null,
      message_for_user: "Free plan limit reached: 3 members (3 in use). Run kanban billing for plan options.",
    });
    assert.equal(failure.hint, "Run kanban billing for plan options.");
  });
  it("pro and complimentary workspaces get no upsell on a limit failure", () => {
    for (const source of ["pro", "complimentary"] as const) {
      const failure = planLimitFailure(d(), billingInfo({ ...base, source }));
      assert.equal(failure.fields.plan, "pro");
      assert.equal(failure.fields.prices, null);
      assert.ok(!("upgrade_url" in failure.fields));
      assert.equal(failure.fields.message_for_user, "Plan limit reached: 3 members (3 in use).");
      assert.equal(failure.hint, null);
    }
  });
  it("a metric without a friendly label is named as the server sent it", () => {
    assert.equal(planLimitFailure({ message: "x", metric: "automationRules", limit: 0, used: 0 }, owner()).message, "Free plan limit reached: 0 automation rules (0 in use).");
  });
});

describe("plan limit CLI output", () => {
  const failure = () => planLimitFailure({ message: "x", metric: "members", limit: 3, used: 3 }, billingInfo({ ...base, source: "free", utm: { medium: "plan_limit", campaign: "members", channel: "shell" } }));
  const limitUrl = `${URL_}?utm_source=cli&utm_medium=plan_limit&utm_campaign=members&channel=shell`;
  it("human: the error line, then the one hint line", () => {
    assert.equal(planLimitCliOutput(failure(), { json: false, quiet: false }), `error: Free plan limit reached: 3 members (3 in use).\nUpgrade to Seridian Kanban Pro: ${limitUrl}`);
  });
  it("KANBAN_NO_UPSELL removes the hint line but keeps the error", () => {
    assert.equal(planLimitCliOutput(failure(), { json: false, quiet: true }), "error: Free plan limit reached: 3 members (3 in use).");
  });
  it("json: one object, no prose lines, exit_code beside the stable code, and quiet changes nothing", () => {
    const out = planLimitCliOutput(failure(), { json: true, quiet: false });
    assert.equal(out.split("\n").length, 1);
    const parsed = JSON.parse(out);
    assert.equal(parsed.code, "plan_limit");
    assert.equal(parsed.exit_code, 1);
    assert.equal(parsed.error, "Free plan limit reached: 3 members (3 in use).");
    assert.equal(planLimitCliOutput(failure(), { json: true, quiet: true }), out);
  });
});
