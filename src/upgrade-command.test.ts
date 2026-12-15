import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { getFunctionName } from "convex/server";
import { POLL_MS, WAIT_TIMEOUT_MS, intervalFromFlags, isInteractive, openableUrl, runUpgrade, waitForPayment, type Interactive } from "./upgrade-command.js";
import { parseArgs } from "./lib.js";
import { main } from "./kanban.js";
import type { CliConvexClient } from "./client.js";

type Row = {
  role: "owner" | "admin" | "member";
  source: "free" | "trial" | "subscription" | "complimentary";
  known?: boolean;
  checkout?: Record<string, unknown>;
  polls?: Array<{ source: Row["source"]; interval?: "month" | "year" | null }>;
  checkoutError?: unknown;
};
const checkoutUrl = "https://checkout.stripe.com/c/pay/cs_test_abc123";
const site = "https://kanban.seridian.dev";

/** Fake Convex client: records every call; never talks to Stripe or a backend. */
function fake(row: Row) {
  const calls: Array<{ kind: "query" | "action"; name: string; args: any }> = [];
  let reads = 0;
  const client = {
    async query(ref: unknown, args: any) {
      const name = getFunctionName(ref as never);
      calls.push({ kind: "query", name, args });
      if (name === "organizations:getBySlug") return row.known === false ? null : { id: "org1", name: "Acme", slug: args.slug, plan: "free", role: row.role };
      if (name === "billing:getWorkspaceBilling") {
        const poll = calls.some((c) => c.kind === "action") ? row.polls?.[Math.min(reads++, (row.polls?.length ?? 1) - 1)] : undefined;
        const source = poll?.source ?? row.source;
        return { organizationId: "org1", plan: source === "free" ? "free" : "pro", source, status: "x", interval: poll?.interval ?? null, currentPeriodEnd: null, canManageBilling: row.role === "owner" };
      }
      throw new Error(`unexpected query ${name}`);
    },
    async action(ref: unknown, args: any) {
      const name = getFunctionName(ref as never);
      calls.push({ kind: "action", name, args });
      if (name !== "billing:createCheckout") throw new Error(`unexpected action ${name}`);
      if (row.checkoutError) throw row.checkoutError;
      return row.checkout ?? { url: checkoutUrl };
    },
  };
  return { client, calls, actions: () => calls.filter((c) => c.kind === "action") };
}

function interactive(over: { outcome?: "active" | "timeout" | "cancelled"; open?: boolean } = {}) {
  const lines: string[] = [];
  const opened: string[] = [];
  let waited = 0;
  const impl: Interactive = {
    print: (line) => void lines.push(line),
    ...(over.open === false ? {} : { open: (url: string) => void opened.push(url) }),
    wait: async (poll) => { waited++; await poll(); if (over.outcome === "active") await poll(); return over.outcome ?? "active"; },
  };
  return { impl, lines, opened, waited: () => waited };
}
const base = { slug: "acme", site, interval: undefined, json: false } as const;

describe("kanban upgrade: owner, not interactive", () => {
  it("monthly by default: one checkout with channel shell; prints price, url and the other option", async () => {
    const f = fake({ role: "owner", source: "free" });
    const result = await runUpgrade({ ...base, client: f.client });
    assert.deepEqual(f.actions(), [{ kind: "action", name: "billing:createCheckout", args: { organizationId: "org1", interval: "month", channel: "shell" } }]);
    assert.equal(result.human, `Seridian Kanban Pro, monthly, $5/month.\n${checkoutUrl}\nAnnual is $48/year: kanban upgrade --annual\nPay on Stripe, then run kanban billing to check.`);
    assert.equal(result.exitCode, 0);
  });
  it("--annual buys the annual plan; a trial owner can subscribe", async () => {
    const f = fake({ role: "owner", source: "free" });
    assert.match((await runUpgrade({ ...base, interval: "annual", client: f.client })).human, /annual, \$48\/year/);
    assert.equal(f.actions()[0].args.interval, "year");
    const trial = await runUpgrade({ ...base, client: fake({ role: "owner", source: "trial" }).client });
    assert.equal(trial.data.can_purchase, true);
    assert.equal(trial.data.plan, "pro");
  });
  it("json: the documented keys, no prose, never opens or waits", async () => {
    const f = fake({ role: "owner", source: "free", checkout: { url: checkoutUrl, expiresAt: "2026-12-16T10:00:00.000Z" } });
    const i = interactive();
    const result = await runUpgrade({ ...base, json: true, client: f.client, interactive: i.impl });
    assert.deepEqual(result.data, {
      workspace: "acme", plan: "free", interval: "monthly", price: "$5/month", checkout_url: checkoutUrl, expires_at: "2026-12-16T10:00:00.000Z",
      can_purchase: true, message_for_user: `Seridian Kanban Pro, monthly, $5/month. Pay on Stripe: ${checkoutUrl}`,
    });
    assert.deepEqual([i.lines, i.opened, i.waited()], [[], [], 0]);
  });
  it("the price Stripe returned is preferred", async () => {
    const f = fake({ role: "owner", source: "free", checkout: { url: checkoutUrl, amountCents: 450, currency: "usd" } });
    assert.equal((await runUpgrade({ ...base, client: f.client })).data.price, "$4.50/month");
  });
});

describe("kanban upgrade: who may buy", () => {
  it("a member or admin never gets a checkout: no action, no url, ask the owner", async () => {
    for (const role of ["member", "admin"] as const) {
      const f = fake({ role, source: "free" });
      const i = interactive();
      const result = await runUpgrade({ ...base, client: f.client, interactive: i.impl });
      assert.deepEqual(f.actions(), [], role);
      assert.equal(result.human, "Ask the workspace owner to upgrade to Seridian Kanban Pro ($5/month or $48/year).");
      assert.equal(result.data.can_purchase, false);
      assert.equal(result.data.checkout_url, null);
      assert.doesNotMatch(JSON.stringify(result), /stripe|polar/i);
      assert.deepEqual([i.opened, i.waited()], [[], 0]);
    }
    const f = fake({ role: "member", source: "trial" });
    await runUpgrade({ ...base, client: f.client });
    assert.deepEqual(f.actions(), []);
  });
  it("a workspace the caller is not in is not found; nothing else is read or created", async () => {
    const f = fake({ role: "owner", source: "free", known: false });
    await assert.rejects(runUpgrade({ ...base, slug: "other-org", client: f.client }), { code: 3 });
    assert.deepEqual(f.calls.map((c) => c.name), ["organizations:getBySlug"]);
  });
  it("already Pro or complimentary: says so and creates nothing", async () => {
    for (const [source, text] of [["subscription", "Seridian Kanban Pro is already active."], ["complimentary", "Seridian Kanban Pro is included for this workspace."]] as const) {
      const f = fake({ role: "owner", source });
      const i = interactive();
      assert.equal((await runUpgrade({ ...base, client: f.client, interactive: i.impl })).human, text);
      assert.deepEqual([f.actions(), i.opened], [[], []]);
    }
  });
  it("no workspace is a usage error", async () => {
    await assert.rejects(runUpgrade({ ...base, slug: undefined, client: fake({ role: "owner", source: "free" }).client }), { code: 2 });
  });
});

describe("kanban upgrade: safety of the link", () => {
  it("a url that is not https on checkout.stripe.com fails closed: nothing printed, opened or polled", async () => {
    for (const url of ["http://checkout.stripe.com/x", "https://evil.example/checkout.stripe.com", "https://checkout.stripe.com.evil.example/x", "https://buy.polar.sh/polar_c_x", "https://billing.stripe.com/p/x", "https://stripe.com/x", "javascript:alert(1)", 5, undefined]) {
      const i = interactive();
      await assert.rejects(runUpgrade({ ...base, client: fake({ role: "owner", source: "free", checkout: { url } }).client, interactive: i.impl }), { code: 1, message: /checkout link/i });
      assert.deepEqual([i.lines, i.opened, i.waited()], [[], [], 0], String(url));
    }
  });
  it("a server refusal surfaces and nothing is printed", async () => {
    const error = Object.assign(new Error("refused"), { data: "Too many checkout attempts. Try again in 10 minutes." });
    const i = interactive();
    await assert.rejects(runUpgrade({ ...base, client: fake({ role: "owner", source: "free", checkoutError: error }).client, interactive: i.impl }), { data: error.data });
    assert.deepEqual(i.lines, []);
  });
});

describe("kanban upgrade: interactive", () => {
  it("prints, opens exactly the validated url, waits; polling is read only", async () => {
    const f = fake({ role: "owner", source: "free", polls: [{ source: "free" }, { source: "subscription", interval: "year" }] });
    const i = interactive({ outcome: "active" });
    const result = await runUpgrade({ ...base, interval: "annual", client: f.client, interactive: i.impl });
    assert.deepEqual(i.lines, [`Seridian Kanban Pro, annual, $48/year.\n${checkoutUrl}\nMonthly is $5/month: kanban upgrade --monthly`, "Waiting for payment. Ctrl-C to stop."]);
    assert.deepEqual(i.opened, [checkoutUrl]);
    assert.equal(result.human, "Seridian Kanban Pro is active. Annual, $48/year.");
    assert.equal(f.actions().length, 1);
    assert.ok(f.calls.slice(f.calls.findIndex((c) => c.kind === "action") + 1).every((c) => c.name === "billing:getWorkspaceBilling"));
  });
  it("a link with shell metacharacters is printed but never handed to the opener", async () => {
    for (const url of ["https://checkout.stripe.com/x?a=1&b=2", "https://checkout.stripe.com/x^y", "https://checkout.stripe.com/x|y", "https://checkout.stripe.com/x%zz", "https://checkout.stripe.com/x%"]) {
      const i = interactive({ outcome: "timeout" });
      await runUpgrade({ ...base, client: fake({ role: "owner", source: "free", checkout: { url } }).client, interactive: i.impl });
      assert.deepEqual(i.opened, [], url);
      assert.match(i.lines.join("\n"), /stripe\.com/);
    }
    const ok = interactive({ outcome: "timeout" });
    await runUpgrade({ ...base, client: fake({ role: "owner", source: "free", checkout: { url: "https://checkout.stripe.com/c/pay/cs_a%2Fb-1" } }).client, interactive: ok.impl });
    assert.equal(ok.opened.length, 1);
  });
  it("openableUrl is a conservative allow-list", () => {
    assert.equal(openableUrl("https://checkout.stripe.com/c/pay/cs_abc-1?x=1"), true);
    for (const bad of ["https://checkout.stripe.com/x&y", "https://checkout.stripe.com/x^", "https://checkout.stripe.com/x|", "https://checkout.stripe.com/<", "https://checkout.stripe.com/\"", "https://checkout.stripe.com/x%zz", "https://checkout.stripe.com/x y", "https://checkout.stripe.com/x\n", "https://checkout.stripe.com/x`", "https://checkout.stripe.com/x\\y", "http://a.polar.sh/x"]) assert.equal(openableUrl(bad), false, JSON.stringify(bad));
  });
  it("without an open helper the link is only printed; an open that throws never fails the command", async () => {
    const quiet = await runUpgrade({ ...base, client: fake({ role: "owner", source: "free", polls: [{ source: "subscription", interval: "month" }] }).client, interactive: interactive({ outcome: "active", open: false }).impl });
    assert.equal(quiet.human, "Seridian Kanban Pro is active. Monthly, $5/month.");
    const i = interactive({ outcome: "timeout" });
    i.impl.open = () => { throw new Error("no display"); };
    assert.equal((await runUpgrade({ ...base, client: fake({ role: "owner", source: "free" }).client, interactive: i.impl })).exitCode, 0);
  });
  it("timeout and Ctrl-C end with the neutral message, exit 0", async () => {
    for (const outcome of ["timeout", "cancelled"] as const) {
      const result = await runUpgrade({ ...base, client: fake({ role: "owner", source: "free" }).client, interactive: interactive({ outcome }).impl });
      assert.deepEqual([result.human, result.exitCode], ["Not completed yet. Run kanban billing to check.", 0]);
    }
  });
  it("a failed poll counts as not yet", async () => {
    const f = fake({ role: "owner", source: "free" });
    let polling = false;
    const original = f.client.query;
    f.client.query = async (ref: unknown, args: any) => { if (polling && getFunctionName(ref as never) === "billing:getWorkspaceBilling") throw new Error("offline"); return original(ref, args); };
    const impl: Interactive = { print: () => {}, wait: async (poll) => { polling = true; return (await poll()) ? "active" : "timeout"; } };
    assert.equal((await runUpgrade({ ...base, client: f.client, interactive: impl })).human, "Not completed yet. Run kanban billing to check.");
  });
});

describe("waiting", () => {
  it("polls gently, stops on success, gives up after a few minutes", async () => {
    let now = 0;
    const sleeps: number[] = [];
    const deps = { sleep: async (ms: number) => { sleeps.push(ms); now += ms; }, now: () => now, signal: new AbortController().signal };
    let calls = 0;
    assert.equal(await waitForPayment(async () => ++calls >= 3, deps), "active");
    assert.equal(calls, 3);
    assert.ok(sleeps.every((ms) => ms >= 2000));
    now = 0;
    assert.equal(await waitForPayment(async () => false, deps), "timeout");
    assert.ok(now >= 2 * 60_000 && now <= WAIT_TIMEOUT_MS + POLL_MS);
  });
  it("an interrupt ends the wait as cancelled; a throwing poll counts as not yet", async () => {
    const controller = new AbortController();
    let calls = 0;
    assert.equal(await waitForPayment(async () => { if (++calls === 2) controller.abort(); return false; }, { sleep: async () => {}, now: () => 0, signal: controller.signal }), "cancelled");
    assert.equal(calls, 2);
    let tries = 0;
    assert.equal(await waitForPayment(async () => { if (++tries < 3) throw new Error("offline"); return true; }, { sleep: async () => {}, now: () => 0, signal: new AbortController().signal }), "active");
  });
});

describe("flags and environment", () => {
  it("--annual, --monthly and --no-wait are switches; both interval flags are a usage error", () => {
    assert.deepEqual(parseArgs(["upgrade", "--annual", "--no-wait", "--json"]), { positionals: ["upgrade"], flags: { annual: true, "no-wait": true, json: true } });
    assert.throws(() => parseArgs(["upgrade", "--annual=yes"]), /takes no value/);
    assert.equal(intervalFromFlags({}), undefined);
    assert.equal(intervalFromFlags({ annual: true }), "annual");
    assert.equal(intervalFromFlags({ monthly: true }), "monthly");
    assert.throws(() => intervalFromFlags({ annual: true, monthly: true }), /either/i);
  });
  it("interactive only on a real terminal, without --json, --no-wait or CI", () => {
    const tty = { stdinTTY: true, stdoutTTY: true, json: false, noWait: false, env: {} as Record<string, string | undefined> };
    assert.equal(isInteractive(tty), true);
    for (const off of [{ stdinTTY: false }, { stdoutTTY: false }, { json: true }, { noWait: true }, { env: { CI: "true" } }, { env: { CI: "1" } }]) assert.equal(isInteractive({ ...tty, ...off }), false);
    assert.equal(isInteractive({ ...tty, env: { CI: "false" } }), true);
    assert.equal(isInteractive({ ...tty, env: { CI: "" } }), true);
  });
});

describe("kanban upgrade through main", () => {
  const saved = { file: process.env.KANBAN_CONFIG_FILE, ws: process.env.KANBAN_WORKSPACE, project: process.env.KANBAN_PROJECT };
  before(async () => {
    process.env.KANBAN_CONFIG_FILE = join(await mkdtemp(join(tmpdir(), "kanban-upgrade-")), "config.json");
    delete process.env.KANBAN_WORKSPACE;
    delete process.env.KANBAN_PROJECT;
  });
  after(() => {
    for (const [k, v] of [["KANBAN_CONFIG_FILE", saved.file], ["KANBAN_WORKSPACE", saved.ws], ["KANBAN_PROJECT", saved.project]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  async function run(argv: string[], row: Row, upgradeInteractive?: Interactive) {
    const f = fake(row);
    const client = { ...f.client, query: async (ref: unknown, args: any) => (getFunctionName(ref as never) === "preferences:getCliDefaults" ? { workspaceSlug: null, projectKey: null } : f.client.query(ref, args)), mutation: async () => { throw new Error("no writes"); } };
    const lines: string[] = [];
    const log = mock.method(console, "log", (...parts: unknown[]) => { lines.push(parts.map(String).join(" ")); });
    try { await main(argv, { client: client as unknown as CliConvexClient, upgradeInteractive }); } finally { log.mock.restore(); }
    return { out: lines.join("\n"), actions: f.actions() };
  }
  it("--json prints one object; --annual maps to the yearly checkout", async () => {
    const { out, actions } = await run(["upgrade", "--workspace", "acme", "--annual", "--json"], { role: "owner", source: "free" });
    assert.equal(JSON.parse(out).checkout_url, checkoutUrl);
    assert.equal(actions[0].args.interval, "year");
  });
  it("a member through main is told to ask the owner and nothing is created", async () => {
    const { out, actions } = await run(["upgrade", "--workspace", "acme"], { role: "member", source: "free" });
    assert.match(out, /Ask the workspace owner to upgrade/);
    assert.deepEqual(actions, []);
  });
  it("--annual with --monthly is a usage error", async () => {
    await assert.rejects(run(["upgrade", "--workspace", "acme", "--annual", "--monthly"], { role: "owner", source: "free" }), /either/i);
  });
});
