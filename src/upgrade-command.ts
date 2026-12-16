/**
 * `kanban upgrade`: one command to start paying. An owner of a Free or trial workspace gets a Stripe checkout link and
 * its price; payment happens on Stripe's hosted page, so no card detail ever enters the terminal or an agent's context.
 * Everyone else is told to ask the owner. In a terminal it also waits for the subscription (read only polling).
 */
import { api } from "./api.js";
import { activeLine, checkoutInfo, formatCheckout, stripeCheckoutUrlOf, type CheckoutInfo, type CheckoutInterval } from "./upgrade.js";
import { CommandError } from "./agents.js";
import { loadBilling, type BillingClient } from "./billing.js";
import { UsageError } from "./lib.js";

export interface UpgradeClient extends BillingClient {
  action(ref: unknown, args: Record<string, unknown>): Promise<unknown>;
}

export type WaitOutcome = "active" | "timeout" | "cancelled";

/** Terminal-only behaviour: printing as it goes, opening the link when the CLI may, and waiting for payment. */
export interface Interactive {
  print(line: string): void;
  open?(url: string): void;
  wait(poll: () => Promise<boolean>): Promise<WaitOutcome>;
}

export const POLL_MS = 3000;
export const WAIT_TIMEOUT_MS = 5 * 60_000;
const NOT_YET = "Not completed yet. Run kanban billing to check.";

/** Polls until the subscription is live, the time is up, or the signal aborts. A failed poll counts as not yet. */
export async function waitForPayment(poll: () => Promise<boolean>, deps: { sleep: (ms: number) => Promise<void>; now: () => number; signal: AbortSignal }): Promise<WaitOutcome> {
  const started = deps.now();
  while (true) {
    if (deps.signal.aborted) return "cancelled";
    let paid = false;
    try { paid = await poll(); } catch { /* try again */ }
    if (paid) return "active";
    if (deps.signal.aborted) return "cancelled";
    if (deps.now() - started >= WAIT_TIMEOUT_MS) return "timeout";
    await deps.sleep(POLL_MS);
  }
}

/** The real terminal behaviour: plain lines, a single status line, Ctrl-C ends the wait politely. */
export function terminalInteractive(open?: (url: string) => void): Interactive {
  return {
    print: (line) => console.log(line),
    open,
    wait: async (poll) => {
      const controller = new AbortController();
      const onInterrupt = () => controller.abort();
      process.once("SIGINT", onInterrupt);
      try {
        return await waitForPayment(poll, { sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now: Date.now, signal: controller.signal });
      } finally {
        process.off("SIGINT", onInterrupt);
      }
    },
  };
}

/** Waiting and opening are for a person at a terminal only: never with --json, --no-wait, CI or a pipe. */
export function isInteractive(input: { stdinTTY: boolean; stdoutTTY: boolean; json: boolean; noWait: boolean; env: Record<string, string | undefined> }): boolean {
  const ci = input.env.CI;
  const inCi = ci !== undefined && ci !== "" && ci !== "0" && ci.toLowerCase() !== "false";
  return input.stdinTTY && input.stdoutTTY && !input.json && !input.noWait && !inCi;
}

/**
 * Only a conservative URL is ever handed to an opener (on Windows it goes through `cmd /c start`, where & ^ | < > " are
 * command syntax). Anything else is still printed, never opened.
 */
export function openableUrl(url: string): boolean {
  return /^https:\/\/[A-Za-z0-9\-._~:\/?#[\]@!$'()*+,;=%]+$/.test(url) && !/%(?![0-9A-Fa-f]{2})/.test(url);
}

export function intervalFromFlags(flags: { annual?: unknown; monthly?: unknown }): CheckoutInterval | undefined {
  if (flags.annual === true && flags.monthly === true) throw new UsageError("Use either --annual or --monthly, not both.");
  return flags.annual === true ? "annual" : flags.monthly === true ? "monthly" : undefined;
}

export async function runUpgrade(input: {
  client: UpgradeClient; slug: string | undefined; site: string | undefined; interval: CheckoutInterval | undefined; json: boolean; interactive?: Interactive;
}): Promise<{ data: CheckoutInfo; human: string; exitCode: number }> {
  if (!input.slug) throw new CommandError("No workspace. Pass --workspace SLUG or set KANBAN_WORKSPACE.", 2);
  const interval = input.interval ?? "monthly";
  const { organizationId, info } = await loadBilling(input.client, input.slug, input.site, false, { medium: "billing", channel: "shell" });
  if (!info.can_purchase) {
    const data = checkoutInfo({ workspace: info.workspace, source: info.source, canPurchase: false, interval });
    return { data, human: data.message_for_user, exitCode: 0 };
  }
  // The server re-checks that the caller owns the workspace, applies the rate limit and validates the link.
  const started = (await input.client.action(api.billing.createCheckout, { organizationId, interval: interval === "annual" ? "year" : "month", channel: "shell" })) as
    { url?: unknown; expiresAt?: string; amountCents?: number; currency?: string } | null;
  const url = stripeCheckoutUrlOf(started?.url);
  if (!url) throw new CommandError("The checkout link was not valid, so it was not shown. Try again.", 1);
  const data = checkoutInfo({ workspace: info.workspace, source: info.source, canPurchase: true, interval, url, expiresAt: started?.expiresAt, amountCents: started?.amountCents, currency: started?.currency });
  const live = input.json ? undefined : input.interactive;
  if (!live) return { data, human: formatCheckout(data, { hint: true }), exitCode: 0 };

  live.print(formatCheckout(data));
  // Check the server's raw string too: newer Node percent-encodes characters like ^ while parsing, which would hide them.
  const raw = typeof started?.url === "string" ? started.url : "";
  try { if (openableUrl(raw) && openableUrl(url)) live.open?.(url); } catch { /* the link is already printed */ }
  live.print("Waiting for payment. Ctrl-C to stop.");
  let bought: "month" | "year" | null = null;
  const poll = async () => {
    try {
      const billing = (await input.client.query(api.billing.getWorkspaceBilling, { organizationId })) as { source: string; interval: "month" | "year" | null };
      if (billing.source !== "subscription") return false;
      bought = billing.interval;
      return true;
    } catch { return false; }
  };
  const outcome = await live.wait(poll);
  return { data, human: outcome === "active" ? activeLine(bought ?? (interval === "annual" ? "year" : "month")) : NOT_YET, exitCode: 0 };
}
