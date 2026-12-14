import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SITE_ORIGIN, PRO_NAME, PRO_PRICES, billingInfo, billingSourceOf, formatBilling, planLimitDataOf, planLimitFailure, siteOriginOf, upgradeUrl } from "./upgrade.js";

const base = { workspace: "acme", isOwner: true, siteOrigin: "https://kanban.seridian.dev" } as const;
const URL_ = "https://kanban.seridian.dev/w/acme/settings/billing";
const limits = { projects: 5, members: 3, openItemsPerProject: 1000, connectedRepos: 1 };
const usage = { projects: 2, members: 3, openItemsMax: 12, connectedRepos: 0 };
const data = { code: "PLAN_LIMIT", message: "Free includes up to 3 members.", metric: "members", limit: 3, used: 3, upgradeTo: "pro" };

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
  it("recognises the server's structured PLAN_LIMIT and nothing else", () => {
    assert.deepEqual(planLimitDataOf({ data }), { message: "Free includes up to 3 members.", metric: "members", limit: 3, used: 3 });
    for (const other of [{ data: "Item not found" }, { data: { code: "OTHER" } }, new Error("boom"), null]) assert.equal(planLimitDataOf(other), null);
  });
  it("owner: machine fields carry the upgrade object and the human hint is one line with the url", () => {
    const failure = planLimitFailure(planLimitDataOf({ data })!, billingInfo({ ...base, source: "free" }));
    assert.deepEqual(failure.fields, {
      error_code: "plan_limit",
      limit: { metric: "members", limit: 3, used: 3 },
      upgrade: {
        can_purchase: true, prices: { monthly: "$5/month", annual: "$48/year" }, upgrade_url: URL_,
        message_for_user: `Blocked: Free includes up to 3 members. Upgrade to Seridian Kanban Pro ($5/month or $48/year): ${URL_}`,
      },
    });
    assert.equal(failure.hint, `Upgrade to Seridian Kanban Pro: ${URL_}`);
  });
  it("member: ask the owner, no link anywhere", () => {
    const failure = planLimitFailure(planLimitDataOf({ data })!, billingInfo({ ...base, isOwner: false, source: "free" }));
    assert.equal(failure.fields.upgrade?.can_purchase, false);
    assert.equal(failure.fields.upgrade?.upgrade_url, null);
    assert.equal(failure.fields.upgrade?.message_for_user, "Blocked: Free includes up to 3 members. Ask the workspace owner to upgrade to Seridian Kanban Pro ($5/month or $48/year).");
    assert.equal(failure.hint, "Ask the workspace owner to upgrade (kanban billing).");
    assert.ok(!JSON.stringify(failure).includes("http"));
  });
  it("plan unknown: still a stable code, the hint points at kanban billing", () => {
    const failure = planLimitFailure(planLimitDataOf({ data })!, null);
    assert.deepEqual(failure.fields, { error_code: "plan_limit", limit: { metric: "members", limit: 3, used: 3 }, upgrade: null });
    assert.equal(failure.hint, "Run kanban billing for plan options.");
  });
  it("pro and complimentary workspaces get no upsell on a limit failure", () => {
    for (const source of ["pro", "complimentary"] as const) {
      const failure = planLimitFailure(planLimitDataOf({ data })!, billingInfo({ ...base, source }));
      assert.equal(failure.fields.error_code, "plan_limit");
      assert.equal(failure.fields.upgrade, null);
      assert.equal(failure.hint, null);
    }
  });
});
