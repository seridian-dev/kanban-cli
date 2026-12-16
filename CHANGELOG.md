# Changelog

## 0.4.1

- Fix: on Node 24 the URL parser percent-encodes characters such as `^`, so the check that keeps shell metacharacters away from the browser opener now also looks at the link exactly as the server sent it. 0.4.0's publish was stopped by this test and never reached npm.

## 0.4.0

Needs Seridian Kanban 0.3.0 or later (billing on Stripe). Older CLIs refuse Stripe checkout links.

- Billing moved from Polar to Stripe. `kanban upgrade` and `kanban billing` print the same output; only the checkout link host changes (now `checkout.stripe.com`, the only host the CLI will open) and the hint reads "Pay on Stripe".

- New `kanban upgrade [--annual|--monthly] [--json] [--no-wait]` starts a Seridian Kanban Pro checkout for the workspace owner (monthly by default) and prints the price and the Stripe link; payment stays on Stripe's page. In a terminal it opens the link like `kanban login` does (local display only), waits for payment and prints `Seridian Kanban Pro is active.`; `--json`, `--no-wait`, CI and pipes only print. Admins and members are told to ask the owner and nothing is created. `kanban billing` is read-only again and points owners at `kanban upgrade`; plan-limit errors add `next_action` (`kanban upgrade`, MCP tool `kanban_checkout`) for owners. Needs the matching backend release.
- New `kanban billing` prints the workspace plan and, for Free or trial workspaces, the Seridian Kanban Pro prices and the billing page link. Only the owner gets the link; admins and members are told to ask the owner. `--json` returns `plan`, `source`, `trial_days_left`, `can_purchase`, `prices`, `upgrade_url`, `limits`, `usage` and `message_for_user`.
- A command refused by a plan limit keeps exit code 1 and now names the limit and adds one hint line on stderr (`KANBAN_NO_UPSELL=1` removes the line). With `--json` the error is one object with `code: "plan_limit"`, `limit`, `current`, `max`, `plan`, `retryable`, `required_role`, `can_purchase`, `upgrade_url` (owners only), `prices`, `message_for_user` and `exit_code`. Upgrade links carry only `utm_source`, `utm_medium`, `utm_campaign` and `channel`. Successful commands and Pro workspaces are unchanged.

## 0.3.4

- Maintenance release with no code changes. It refreshes the package's published maintainer contact to support@seridian.dev.

## 0.3.3

- New `kanban mcp [--client claude|codex|chatgpt|grok] [--mcp-url URL]` prints the remote MCP URL (`https://kanban.seridian.dev/mcp`) and the setup for each AI client. It never reads or prints a credential. ChatGPT and Grok say to add the URL and sign in when prompted.
- New `kanban agents list|create|revoke --workspace SLUG` manages agent credentials. It uses the stored `kanban login` session. `create` prints the credential once; `revoke` ends every credential of an agent at once.
- The CLI now updates itself. Once per day it checks npm (2-second timeout, cached in `~/.config/kanban/update-check.json`); when a newer version is published and the CLI is installed globally, it installs the release and re-runs the original command with the new version. The check is skipped for `CI=true`, `KANBAN_NO_UPDATE=1`, `--json` without a terminal, and npx runs; any failure prints one hint and the command continues.
- Cards in the Shadow Realm can no longer be destroyed. `kanban items rm KEY --purge` now exits 2 with "Cards in the Shadow Realm can't be destroyed. Use `kanban items restore KEY` to bring one back." and sends nothing, with or without `--yes` or `--dry-run`. The purge path and its `workItems.destroyForever` call were removed from the CLI.
- `kanban schema` no longer marks `--purge` as destructive; it is listed as refused.

## 0.3.2

- Fix: regenerate package-lock.json with npm 11 (the version the publish runner uses) so `npm ci` includes every platform's esbuild package. 0.3.0 and 0.3.1 could not publish.

## 0.3.1

- Fix: refresh package-lock.json so the npm trusted-publishing workflow can install (0.3.0's tag could not publish).

## 0.3.0

- `kanban items rm KEY --yes` now banishes the card and its subtree to the Shadow Realm instead of deleting it. The output names the restore command. Older CLI versions still call `workItems.remove`, which the server now banishes instead of deleting.
- New `kanban items restore KEY` summons a banished card back, with the cards banished along with it.
- New `kanban items rm KEY --purge --yes` destroys a banished card forever. It needs `--yes`, and the card must already be banished. Only workspace owners and admins can destroy; other roles get the server's message plus a hint.
- New `kanban shadow-realm list [--workspace SLUG] [--project KEY] [--json]` lists banished cards with who banished them and when.
- `items restore` and `items rm --purge` accept `--dry-run`; both print what would change and send nothing.
- `kanban schema` marks `items rm --purge` as destructive. `kanban --help`, `agent-help`, the CLI guide and the README describe the Shadow Realm.
