# Kanban CLI guide

Use this guide to work with Kanban from a terminal or coding agent. The CLI signs in through your browser and connects through `kanban.seridian.dev`.

## Install

Install the published package with npm:

```sh
npm install -g @seridian/kanban-cli
kanban login
kanban agent-help
```

Your browser opens. Sign in to Kanban and choose **Authorize CLI**. After approval, the browser tab tries to close itself; if the browser keeps it open, it says you can close it. Return to your terminal. The CLI token is saved under `~/.config/kanban/auth.json` with owner-only file and directory permissions. It expires after three days; run `kanban login` again to reconnect. `kanban logout` removes the token from this computer.

### Sign in from another device

The browser flow returns the token to a local callback on `127.0.0.1`, so it only works when the browser runs on the same machine as the CLI. Over SSH or on a headless machine, use the one-time code flow:

```sh
kanban login --code        # --no-browser is an alias
```

The CLI prints a URL. Open it on any device, sign in, and choose **Authorize CLI**. The page shows a code such as `KJ7Q-M2XP`; type it at the `Code:` prompt (case, spaces, and dashes do not matter). A code works once and expires after five minutes. A wrong or expired code can be retyped up to three times. The token is saved to the same file, with the same permissions, as the browser flow. The prompt needs an interactive terminal; with piped or redirected input the command exits with an error.

Plain `kanban login` chooses the code flow when `SSH_CONNECTION` or `SSH_TTY` is set, or on Linux when neither `DISPLAY` nor `WAYLAND_DISPLAY` is set. Otherwise it opens the browser. `kanban login --browser` forces the browser flow. The code flow still opens a local browser when a display is available, but never requires one.

The URL carries only a challenge: the SHA-256 hash of a random verifier that stays on your machine. The code alone cannot be redeemed without that verifier.

### Without an interactive terminal

When `kanban login --code` cannot prompt (a script, piped input, or a command an agent runs for you), it prints the
link and keeps its secret verifier in `~/.config/kanban/pending-login.json` (owner-only, valid 5 minutes). Open the
link on any device, choose **Authorize CLI**, then finish with the code the page shows:

```sh
kanban login --code KJ7Q-M2XP
```

An invalid code keeps the pending sign-in so you can retry until it expires.

## First use

```sh
kanban auth whoami
kanban projects list
kanban agent-help
```

The CLI connects to `https://kanban.seridian.dev` by default, so you do not need to set `KANBAN_URL`. To use another Kanban website, set `KANBAN_URL` to that website address. `KANBAN_PROJECT` and `KANBAN_USER` are optional defaults. You can save those defaults locally:

```sh
kanban config set site https://kanban.seridian.dev
kanban config set user alex
kanban config set workspace acme
kanban config set project WEB
kanban config
```

The config file is `~/.config/kanban/config.json`, with owner-only permissions. It contains no credentials; login tokens remain in a separate protected file.

Link a Git repo to a project once. From the repo root, run `kanban link --workspace acme --project WEB`. You can link a specific folder with `kanban link --workspace acme --project WEB --path ./packages/api`. Run `kanban context` in a nested folder to check the selected workspace and project. The nearest folder link wins, so a subfolder can point to a different workspace project. Use `kanban links list` to review mappings and `kanban links remove --path ./packages/api` to remove one. `kanban projects open WEB` opens that project in the browser.

Project selection is resolved in this order: `--project`, `KANBAN_PROJECT`, the nearest linked folder, the saved default project, then the account's CLI default in Kanban settings. Workspace selection follows the same order with `--workspace`, `KANBAN_WORKSPACE`, folder link, saved default, and account default. Account defaults are fetched only when no local value is available. Run `kanban defaults` to see each effective value and its source; set account values in **Kanban → Settings → CLI defaults**.

The CLI checks npm for a newer version at most once every 24 hours with a 2-second timeout and stores the result in `~/.config/kanban/update-check.json`. When the CLI was installed globally, a newer release is installed automatically and the command re-runs with the new version; otherwise it shows an update notice after the command completes. A failed check or install prints one hint and the command continues. The check is skipped when `CI=true`, `KANBAN_NO_UPDATE=1`, `--json` runs without a terminal, the CLI runs under npx, or the command is `help`, `agent-help`, `schema`, or `update check`. Run `kanban update check` to force a check and show the result. Set `KANBAN_NO_UPDATE=1` to disable the auto-update (and `KANBAN_NO_UPDATE_CHECK=1` to also disable the post-run notice).

Every request goes through one HTTP helper. Reads (Convex queries and GET requests) retry on network errors, HTTP 429, and HTTP 500, 502, 503 and 504. A read gets up to 5 attempts in total: the first try, then up to 4 retries with waits of about 0.5 s, 1 s, 2 s and 4 s, each with up to 25 % jitter. A `Retry-After` header is honored; a wait longer than 30 s fails at once and asks you to try later. Rule errors (a server message such as a rejected move) and not-found results are never retried. Set `KANBAN_RETRIES` to change the number of retries after the first attempt (an integer from 0 to 10, default 4). `--no-retry` or `KANBAN_RETRIES=0` makes one attempt.

When a request still fails, the CLI says which kind of failure it was and exits with code 1. "You appear to be offline" means the site's domain cannot be reached either, so check the connection. "Kanban server error" means the site answered but the server or backend failed, so try again in a moment.

Writes are never retried automatically, because the server has no idempotency keys yet, so a retried create could duplicate work. If a write fails transiently, the CLI says the write may or may not have been applied and names the read command to check first, for example `kanban comment list KEY` after `comment add`. Run that check, and only retry the write if it did not happen.

Sign out on this computer with `kanban logout`. This removes its saved session; the short-lived session expires automatically.

## Everyday work

```sh
kanban items list --status in_progress --limit 15 --compact --json
kanban items get WEB-12 --json
kanban items move WEB-12 --status in_progress
kanban comment add WEB-12 --body "Progress: implementation started"
kanban changelog WEB
```

`KANBAN_PROJECT` supplies the default project key. Pass `--project KEY` when working across projects. Add `--json` for machine output, and combine `--compact` with `--limit` to keep output small.

## Common commands

```text
kanban projects list
kanban projects update WEB [--name NAME] [--description TEXT] [--workspace SLUG]
kanban projects move WEB --folder NAME|none
kanban folders list [--workspace SLUG]
kanban folders create NAME [--parent FOLDER]
kanban folders rename FOLDER --name NEW
kanban folders delete FOLDER --yes
kanban shadow-realm list [--workspace SLUG] [--project KEY]
kanban items rm WEB-12 --yes
kanban items restore WEB-12
kanban tree WEB
kanban items list --project WEB [--status S --assignee A --type T --epic WEB-1 --q text --limit N --compact]
kanban items get WEB-12
kanban items create --project WEB --type story --title "..."
kanban items update WEB-12 --status in_review
kanban items move WEB-12 --status in_progress
kanban items breakdown WEB-12 --text "Validate API @sam\nAdd review screen @alex"
kanban sprints list --project WEB
kanban next --project WEB [--assignee NAME] --json
kanban plan --project WEB --json
kanban comment add WEB-12 --body "..."
kanban changelog WEB [--write CHANGELOG.md]
kanban git status --project WEB
kanban gh sync --project WEB --dry-run
kanban mcp --client codex
kanban agents list --workspace SLUG
kanban agent-help
```

Rename a project or edit its description with `kanban projects update WEB --name "Web app" --description "Customer site"`. At least one of `--name` or `--description` is required. `--description ""` clears the description. The project key never changes. Only owners and admins of the workspace can update a project, and `--workspace` is needed only when more than one workspace you manage has that key.

Folders group projects inside a workspace. `kanban folders list` prints them as a tree, and `kanban projects list` has a FOLDER column (`-` at the top level; JSON carries `folderName` and `folderId`). `kanban projects move KEY --folder NAME` files a project in a folder, and `--folder none` moves it to the top level. Folders nest one level deep. Refer to a folder by name or id. If a name matches more than one folder, the command exits `2` and lists the matches. `kanban folders delete FOLDER --yes` deletes only the folder: its projects and subfolders move to the top level. The `--yes` flag is required.

`kanban next` prints the one card to pick up next. It only considers non-epic cards in the active sprint (or any sprint when none is active) that are `todo` (or `backlog` when no todo exists), whose dependencies are all done, and that are unassigned or assigned to `--assignee` (default: the CLI actor). Ties go to priority (urgent, high, medium, low, none), then sprint state, rank, and number. When nothing qualifies it says why, for example that cards are blocked by open dependencies. `kanban plan` summarizes the active sprint (or the next planned one): ready, blocked with their blocking keys, in progress, in review, done, and points. Both commands are read-only.

The full help text is available with `kanban help`. The server checks hierarchy, dependencies, project membership, and other write rules. Exit codes are `0` success, `1` server/runtime error, `2` invalid command, and `3` not found.

## Machine-readable schema

`kanban schema` prints JSON describing every command: its arguments, flags with types, required flags, allowed values, whether `--json` is supported, and whether it deletes or invalidates data. It always prints JSON, runs offline, and does not read your saved login or config. Agents should use it instead of parsing `kanban help`.

```sh
kanban schema | head -c 400          # { "version": "...", "commands": [...] }
kanban schema items create           # one command
```

Each command entry has `command`, `summary`, `args`, `flags`, `json`, and `destructive`. Flag types are `string`, `boolean`, `number`, and `list` (comma-separated). `values` lists the accepted values where the CLI enforces them, such as statuses, types, and priorities. The schema is checked by tests against the help text and the parser's boolean flags, so a command added to the help text without a schema entry fails `npm test`. An unknown command name exits `3` and prints a JSON error to stderr.

Global options `--workspace` and `--url` are not listed per command; they are set with `KANBAN_WORKSPACE`, `KANBAN_URL`, or `kanban config set`.

## Remote MCP and agent credentials

`kanban mcp` prints the remote MCP URL, `https://kanban.seridian.dev/mcp`, and a ready-to-paste setup for Claude Code, Codex, ChatGPT or Grok. Use `--client NAME` for one client. Override the URL with `KANBAN_MCP_URL` or `--mcp-url`; it must be https (or http on localhost only) and must not carry a query string. The command makes no network call and never reads or prints a credential.

- **Claude Code and Codex** read a pasted agent credential from `KANBAN_TOKEN`. The snippets refer to that variable only.
- **ChatGPT and Grok** add the URL and sign in when the app prompts you. Kanban's OAuth sign-in handles it, so no credential is pasted.

`kanban agents` manages the agent credentials for a workspace. It uses the session from `kanban login`, so run that first. Name the workspace with `--workspace SLUG`, `KANBAN_WORKSPACE`, a linked folder, or the saved default. The session token is never printed.

```sh
kanban login
kanban agents create --workspace acme --name "Claude Code" --client claude_code --scopes read,write --days 30 [--projects WEB,KAN]
kanban agents list --workspace acme
kanban agents revoke AGENT_ID
```

`agents create` prints the `kbn_agt_` credential once. Store it in your client's secret setting right away; it cannot be shown again. If it is lost, create a new credential and revoke the old one. `agents revoke` ends every credential the agent has at once, and it cannot be undone.

Exit codes for `kanban agents`: `1` when you are not signed in (run `kanban login`), `2` for invalid flags, and `3` when the workspace, a `--projects` key, or the agent is not found.

## Plans and limits

`kanban billing` is read-only and never buys anything. For an owner it points at `kanban upgrade`. The link is `<site origin>/w/<slug>/settings/billing` plus the attribution query described below, built from the CLI's site (default `https://kanban.seridian.dev`, or the website set with `KANBAN_URL`; https or loopback http only) and the workspace slug the server returned.

```json
{ "workspace": "acme", "plan": "free", "source": "free", "trial_days_left": null, "can_purchase": true,
  "prices": { "monthly": "$5/month", "annual": "$48/year" },
  "upgrade_url": "https://kanban.seridian.dev/w/acme/settings/billing?utm_source=cli&utm_medium=billing&channel=shell",
  "limits": { "projects": 5, "members": 3, "openItemsPerProject": 1000, "connectedRepos": 1 },
  "usage": { "projects": 2, "members": 3, "openItemsMax": 12, "connectedRepos": 0 },
  "message_for_user": "Free plan. Upgrade to Seridian Kanban Pro ($5/month or $48/year): https://kanban.seridian.dev/w/acme/settings/billing?utm_source=cli&utm_medium=billing&channel=shell" }
```

`source` is `free`, `trial`, `pro` or `complimentary`. `can_purchase` is true only for the workspace owner on Free or trial; otherwise `upgrade_url` is `null`. Pro and complimentary workspaces carry no prices and no link. `limits` and `usage` appear for Free only.

### Upgrade

`kanban upgrade` is for the workspace owner. It creates a Stripe checkout, then prints the price and the link; the card is entered on Stripe's page, never in the terminal. Monthly is the default, `--annual` buys yearly, and the output names the other option.

```
$ kanban upgrade --workspace acme
Seridian Kanban Pro, monthly, $5/month.
https://checkout.stripe.com/c/pay/cs_...
Annual is $48/year: kanban upgrade --annual
Pay on Stripe, then run kanban billing to check.
```

- Only the owner gets a link. Admins and members read "Ask the workspace owner to upgrade" and nothing is created. A Pro or complimentary workspace is told so and nothing is created. A workspace you are not in is "not found".
- In a terminal (not `--json`, not `--no-wait`, not `CI`) the command opens the link the way `kanban login` opens the browser (only with a local display; never over SSH), prints `Waiting for payment. Ctrl-C to stop.`, checks the plan every few seconds (read only, never a second checkout) for up to five minutes, and ends with `Seridian Kanban Pro is active. Monthly, $5/month.` or `Not completed yet. Run kanban billing to check.`
- `--json` prints one object and never opens or waits: `workspace`, `plan`, `interval` (`monthly` or `annual`), `price`, `checkout_url`, `expires_at` (when Stripe gives one), `can_purchase`, `message_for_user`. `checkout_url` is `null` unless `can_purchase`.
- The link is checked to be https on checkout.stripe.com before it is shown. Creating checkouts is limited per workspace (six per ten minutes, shared with the web and MCP).
- Agents: give the link to the person; never open it or pay yourself. The MCP tool is `kanban_checkout`.

A command refused by a plan limit still exits `1` (the CLI has no per-reason exit codes; the MCP contract also documents `plan_limit` as `1`). Human mode writes the error plus one hint line to stderr: `kanban upgrade` (and the link) for the owner, "Ask the workspace owner to upgrade" otherwise. With `--json` stderr is one object with no prose, and `code` is the string `plan_limit` (the numeric exit code moves to `exit_code`):

```json
{ "error": "Free plan limit reached: 3 members (3 in use).", "code": "plan_limit", "limit": "members", "current": 3, "max": 3,
  "plan": "free", "retryable": false, "required_role": "owner", "can_purchase": true,
  "upgrade_url": "https://kanban.seridian.dev/w/acme/settings/billing?utm_source=cli&utm_medium=plan_limit&utm_campaign=members&channel=shell",
  "next_action": { "cli": "kanban upgrade", "mcp_tool": "kanban_checkout" },
  "prices": { "monthly": "$5/month", "annual": "$48/year" },
  "message_for_user": "Free plan limit reached: 3 members (3 in use). Upgrade to Seridian Kanban Pro ($5/month or $48/year): https://kanban.seridian.dev/w/acme/settings/billing?utm_source=cli&utm_medium=plan_limit&utm_campaign=members&channel=shell",
  "exit_code": 1 }
```

`upgrade_url` is omitted when `can_purchase` is false (admins and members): `message_for_user` then says to ask the workspace owner. If the plan could not be looked up, `plan` is `null` and the message points at `kanban billing`. Pro and complimentary workspaces get the error and no upgrade fields. The MCP `plan_limit` tool error carries the same fields, as a normal tool result with `isError: true`.

Set `KANBAN_NO_UPSELL=1` to drop the hint line; the error itself stays. Links carry only `utm_source=cli`, `utm_medium` (`billing` or `plan_limit`), `utm_campaign` (the limit) and `channel` (`shell` or `mcp`). `kanban billing` never opens a browser. Successful commands never print any of this. Agents: tell the person what was blocked and relay `message_for_user`; do not retry, work around the limit or try to purchase.

## Agent safety

1. Run `kanban agent-help` for the short workflow.
2. Find a small assigned card with `items list` and `--limit`.
3. Read the card with `items get` before editing it.
4. Move it into progress and leave a short comment as work proceeds.
5. Ask before deleting work. `items rm` requires `--yes` and banishes the card and its children to the Shadow Realm. Cards in the Shadow Realm are never destroyed, so there is no purge: `items rm --purge` exits 2 and sends nothing.
6. Dry-run before any destructive or bulk write (see below).

## Dry runs

Every board write command accepts `--dry-run`: `items create|update|move|rm|restore|breakdown|distribute|bulk`, `comment add`, `sprints create|start|complete`, `projects create|update|move`, `folders create|rename|delete`, `gh pr`, and `git connect|rotate-secret`. A dry run resolves keys and checks flags exactly as the real run does, so the same usage errors and not-found errors appear. It then prints what would change and exits `0` without sending any write.

```sh
kanban items rm WEB-12 --yes --dry-run          # lists WEB-12 and every child key
kanban items bulk --ids WEB-1,WEB-2 --status done --dry-run
kanban items update WEB-5 --status in_review --dry-run --json
```

With `--json` the output is `{ "dryRun": true, "wouldChange": [{ "action": "items.update", "keys": ["WEB-5"], "fields": { "status": "in_review" } }] }`. Each entry has an `action`, the item `keys` it touches (for `items rm`, the whole subtree), and the `fields` as typed. `items rm --dry-run` without `--yes` is refused the same way the real run is, so preview a delete with `--yes --dry-run`.

Limits: `breakdown` reports the text it would parse, not the child keys (the server parses it). `distribute` reports the people, not the chosen children. `gh pr` reports the PR it would open. `gh sync --dry-run` keeps its own plan output. Local commands (`link`, `config set`, `hooks install`, `links remove`) change only local files and have no dry run.

Idempotency keys are not supported yet. The server API the CLI calls takes no idempotency argument (`src/api.d.ts` has none), so the CLI does not send one. A retried write can create a duplicate until the server supports keys.

## Shadow Realm

`kanban items rm KEY --yes` is a soft delete: it moves the card and its subtree to the Shadow Realm and prints `Banished KEY to the Shadow Realm (restore with: kanban items restore KEY)`. A banished card is read-only until it is restored.

- `kanban items restore KEY` summons the card back to its old column and position, along with the cards banished with it. A card banished on its own stays banished when its parent is restored.
- `kanban shadow-realm list [--workspace SLUG] [--project KEY] [--json]` lists banished cards with who banished them and when. The list needs a workspace; a card in a personal project cannot be listed here.
- Cards in the Shadow Realm are never destroyed. `kanban items rm KEY --purge` exits 2 with a message pointing to `kanban items restore KEY`; nothing is sent.

Every command accepts `--json`. `--dry-run` works on `items rm` and `items restore`: it resolves the keys, reports what would change, and sends nothing.

## GitHub issue sync

`kanban gh sync` mirrors a project to GitHub issues through the `gh` CLI (`gh auth login` first). Kanban is the ground truth:

- **Kanban → GitHub:** one issue per open card, titled `[KEY] title`. Each issue gets labels (`type:`, `priority:`, `status:`, `area:`), the sprint as a milestone, acceptance criteria as a checklist, and native sub-issues and blocked-by links. Titles, bodies, labels, milestones, and open/closed state are overwritten from Kanban on every run. Done cards close their issue.
- **GitHub → Kanban:** open issues without a Kanban key become backlog cards (`bug` if labelled bug), and the issue is stamped with the new key. GitHub comments are copied to the card, and card comments are copied to the issue, each only once. An issue closed on GitHub, for example by a merged PR, moves its card to `in_review` for a person to confirm; it is never reopened.
- **Repo:** `--repo owner/name`, else the repo saved by `kanban link` (detected from the `origin` remote), else `origin`. Upstream remotes are never used.
- **Flags:** `--dry-run` prints the plan. `--include-done` also mirrors done cards. `--no-comments` skips comment sync. `--relink` re-applies sub-issue and dependency links. `--board-url` adds a board link to each issue; save it once with `kanban link --project KEY --board-url URL`. Label an issue `kanban-ignore` to keep it out of Kanban.

- **Pull requests:** a PR that delivers a card links to it in one of three ways: the key in its title or branch name (`PP-55: …`, `fix/pp-55-…`), or a closing phrase in its body (`Closes #28`, `Fixes PP-55`). A key only mentioned in the body doesn't count. The card's issue lists its PRs. When a PR opens, the card gets one comment and moves to `in_review` if it was earlier in the flow; a merge adds a comment. Nothing is ever moved to `done`. Skip this with `--no-prs`.
- **`kanban gh pr [KEY]`** opens a PR for the current branch titled `KEY: card title`, with `Closes #issue` and the card's acceptance criteria. It takes the key from the argument, the active item (`kanban hooks set-item`), or the branch name. It then comments on the card and moves it to `in_review` (unless `--draft`). Flags: `--base`, `--title`, `--body`.
- **`kanban gh issue [KEY]`** prints the card's GitHub issue URL.

Each issue body ends with a hidden `<!-- kanban:KEY -->` marker, so no local state is needed and any machine can run the sync.

## Git hooks

From the repository where you want local checks, link it to a Kanban project, set the active card, then install the hooks:

```sh
kanban link --project WEB
kanban hooks set-item WEB-12
kanban hooks install
kanban hooks doctor
```

The pre-commit check requires the active item to belong to the selected project and be `in_progress` or `in_review`. The pre-push check requires every outgoing commit to reference an item in that project; each item must exist and be `in_progress`, `in_review`, or `done`. Checks need a working CLI login and Kanban connection; missing context, an offline server, or a stale item blocks the Git operation with an error. Set a new active item with `kanban hooks set-item KEY` when switching work. The installer respects `core.hooksPath`, leaves existing hooks and Git config untouched, and asks you to chain the Kanban check manually. These are local workflow checks and can be bypassed; require CI status checks and branch protection when enforcement must be reliable.
