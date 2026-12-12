# DSH_CostLive

> A **live cost dashboard** for [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) sessions:
> it re-scans the session logs every 20 seconds, prices four token buckets per model
> (uncached input / output / cache write / cache read), and shows spend, cache hit rate,
> running sessions and historical detail in the browser.
> It can run on a single machine, or keep the statistics plus the official-console sync on an
> always-on VM while the host only pushes sessions and credentials.

[![Node](https://img.shields.io/badge/node-%E2%89%A522.15-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![tests](https://github.com/4478sc/DSH_CostLive/actions/workflows/test.yml/badge.svg)](https://github.com/4478sc/DSH_CostLive/actions/workflows/test.yml)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![dependencies](https://img.shields.io/badge/dependencies-0-success)](#project-layout)

![Live cost dashboard (demo data)](assets/preview.png)

The screenshot is generated from synthetic data shipped with the repository
(`tools/make-demo-home.mjs`); it contains no real session content.

English | [简体中文](README.md)

---

## What this is

DSH writes the full event stream of every session to zstd logs under `~/.dsh/sessions/`,
but the UI only shows token totals — no money, no cross-session roll-up. This project fills
that gap:

- **Zero dependencies** — only the Node.js standard library (`node:zlib` zstd, `node:http`); no `npm install`.
- **Read-only** — it reads session logs and the projection cache; it never writes DSH data or configuration. Billing settings only write CostLive’s own local file.
- **Local** — binds to `127.0.0.1` by default, the page has no auth, and nothing is sent to external services.
- **Verifiable** — `--verify` reconciles every session against DSH's own `tokenUsage` projection; costs are
  recomputed from events, where a later sample replaces the streamed one and a retry counts as a second billed sample.

It ships a CLI (`dsh-cost`) and a local web page (`dsh-cost-live`). The page reuses the same
collect / price / render code as the report, so page numbers always match the CLI.

---

## Features

| Feature | Description |
|---|---|
| 20-second live refresh | The browser polls `/api/fragment` and replaces only the report body, so scroll position and expanded rows survive |
| Multiple sources | Scans several DSH homes at once (this machine plus a mirror pushed from another box), merges them and labels the origin |
| Four time ranges | `All time` / `Last 30 days` / `Last 7 days` / `Today`; cards, model table and detail rows recompute together and the choice is persisted |
| Per-day view | "By session / By day"; the by-day view buckets each sample by its own time, splitting midnight-crossing sessions in two, so it answers "how much did today actually cost" |
| Running first | Running main sessions → running subagents → finished (cost descending); running rows are highlighted with a pulsing label; a step with no update for 2 hours counts as abandoned (a killed DSH leaves an `openStep` behind) |
| Role and parent name | Session detail and the by-day detail both label "main session / subagent"; a subagent also shows **its direct parent session's title**, resolved from the same source's complete session set even when the parent is outside the active range, filtered out, or paged away. A missing or untitled parent shows "parent session name unavailable" — the session id is never used as the name |
| First 5 rows | Only five rows on first paint; "show more (N left)" **reveals five more rows per click**; once expanded, a "show less" button collapses straight back to the first page (the main button also becomes "show less" when everything is visible), and the state survives refreshes and filters |
| Per-model summary | Four token buckets, cost, **average price per 1M tokens** and share per provider/model; unpriced models are flagged; two-tier models (DeepSeek) are split into peak/off-peak rows |
| Peak/off-peak pricing | `deepseek-v4.1-flash` picks its tier from **each sample's own timestamp** on weekdays, and a session that crosses the boundary is priced in two parts; summary, session detail and daily detail all show the "（峰值）/（谷值）" rows |
| Cache and unit price | Cache hit rate and cache-read volume; "Token均价" (price per million tokens) only counts priced tokens, keeps CNY and USD apart and ignores unpriced models |
| Three modes | Local HTTP server (recommended), `file:///` with a background rebuild, one-shot static snapshot |
| Read-only API | `/api/fragment`, `/api/report`, `/api/health` for scripts or other dashboards |
| Report export | HTML / JSON / CSV, terminal tables, and per-turn / per-step detail for a single session |

---

## Real price (per-payment subscription amortization)

Open "Billing settings" and record each OpenCode and Codex subscription or renewal: **every record is one single-period payment** in USD with its start date. Then use the "Usage pricing / Real price" buttons above the editor to switch instantly without saving again; mode changes never save unsubmitted edits. Each provider needs at least one record; use 0 for no subscription, not a blank. Any calendar day is a valid start (mid-month included), same-price renewals are ordinary records, and existing records are never copied into invented renewals.

- **One record = one period**: billed over `[start, same day next month)`. The start day is billed and the expiry day is not, so the last billed day is the day before the expiry; that period's day count is the amortization denominator. When the next month has no such day the month end becomes the exclusive expiry too: a `Jan 31` start bills through `Feb 27` and `Feb 28` is the expiry (`Feb 29` in a leap year); a `Mar 31` start bills through `Apr 29` and `Apr 30` is the expiry.
- **Renewal on the expiry day**: the old period already ends the day before, so a same-provider record starting on that day charges the day only through the new period (which runs until the same day of the following month, exclusive).
- **Renewal after the expiry day**: the old period ends the day before the expiry, and the gap from the expiry day to the new start date is free.
- **No renewal**: the expiry day and every later day cost nothing — **nothing renews implicitly**.
- **Renewal before the expiry day**: to avoid charging one provider twice, the old period ends the day before the new start, and its payment is still spread over exactly the days it covers (so its daily rate rises); the new period starts on its own date. Only same-provider records truncate a period, never another provider's records.
- Daily amount = that payment ÷ the period's full covered day count. The denominator never shrinks with the selected range or with "today"; today counts in full and future days are not charged. Cumulative rounded micro-USD shares make a whole period add up to the amount paid exactly, so display rounding never decides a total.
- Today / 7 days / 30 days / All time use **Asia/Shanghai** sample dates, not session creation dates. Days without tokens still incur subscription cost, reported as idle cost.
- Host and VM usage is combined by provider before charging each payment once. Subscription cost replaces OpenCode/Codex console/list prices rather than adding to them. Native log tokens do not depend on timely console archives.
- Real-price daily costs initially show the latest 7 days. Each "Show more" adds 7 days; "Show less" returns to the first page. Live refresh preserves the expanded page count; pagination never changes totals.
- Real mode reports provider totals, daily costs and effective price per million tokens, with **no model or session allocation**. The overall USD average includes idle cost and divides by four-bucket tokens in the configured USD scope; no tokens means "—". CNY/USD are never converted.
- Usage before a subscription's effective date is marked incomplete, not backfilled at the current rate. Gap days belong to no period: they cost nothing and are not reported as incomplete. Undated tokens are disclosed separately and excluded from daily costs/averages.
- Settings live in the backend’s git-ignored config/billing.local.json. In a VM deployment, host localhost:4173 forwards over SSH to the VM: both entries share one backend and settings. The existing host SSH uploader transfers usage automatically. Deployments must preserve this file.
- The meaning changed from "a monthly fee stays in force" to "one payment per subscription or renewal": existing dates and amounts are read as they are, never auto-copied into a renewal chain, and the real configuration file is never rewritten. To pause a subscription, simply stop adding records after it expires; a zero-price record is still valid as a placeholder (that period costs 0).
- The mode is saved server-side; the web page, CLI and JSON/CSV use the same calculator. JSON referenceUsage contains reference prices only and does not contribute to real totals; top-level sessions is empty because session costs are not allocated.
- An open settings editor is protected from polling fragment replacement; close it to resume. Static HTML supports viewing, not saving settings; edit through the live service or regenerate it.

Both CLI entry points accept --billing <file> and --billing-mode usage|real. In real mode, --since/--until select Shanghai calendar dates (YYYY-MM-DD; ISO timestamps require a zone). Partial-scope model/workspace/top/priced-only filters are rejected to avoid dividing full subscription cost by partial usage. The page has no subscription import/export or current-view export buttons. CLI and GET /api/report or /api/report.csv still support report output.

Settings writes require a **loopback connection**, same-origin JSON PUT /api/billing and X-CostLive-Settings: 1. LAN access is read-only: CSRF checks are not authentication. Use an SSH local port forward and localhost for remote administration; never expose the unauthenticated report service publicly. The endpoint only writes local CostLive settings, never DSH logs or credentials.

See [billing.example.json](config/billing.example.json): opencode's `2026-11-01` and `2026-12-01` records (both 20 USD) show a same-day renewal (11/01–11/30 and 12/01–12/31, with 12/01 charged only by the new period), while codex's single `2026-11-15` record (100 USD) shows no renewal (11/15–12/14 inclusive, 12/15 is the exclusive expiry, then no cost). For a VM frontend, copy config/vm-dashboard.example.json to ignored config/vm-dashboard.local.json and set the SSH target, key path and existing host push-loop script. The dsh-cost-live.cmd launcher starts a reconnecting SSH forward and uploader instead of a second accounting backend; the existing ensure-host-sync watchdog uses the same mode. Port 4173 conflicts are reported without killing unrelated processes. Example prices are not your actual fees.

---

## Quick start

Requires **Node.js ≥ 22.15** (for `node:zlib` zstd support). No dependencies to install.

```powershell
git clone https://github.com/4478sc/DSH_CostLive.git
cd DSH_CostLive

# 1) Try it out: generate 11 synthetic sessions (written to demo-home/, delete any time)
node tools/make-demo-home.mjs
node bin/dsh-cost-live.mjs --home demo-home

# 2) Use your own data: reads $DSH_HOME, then ~/.dsh
node bin/dsh-cost-live.mjs
```

Open the address printed in the console (default <http://127.0.0.1:4173/>); `Ctrl+C` stops it.

On Windows you can also double-click:

| File | Purpose |
|---|---|
| `dsh-cost-live.cmd` | Local HTTP server (recommended, updates in place); reads `config\sources.json`, merges host + VM by default and starts / reuses both sync loops through `tools\ensure-host-sync.ps1` |
| `dsh-cost-vm-sync.cmd` | Every 20 s, incrementally sync the VM's `~/.dsh` into `.dsh-vm/` and keep the window open; the VM target comes from arguments, then `config\vm-sync.local.cmd` (git-ignored, see the `.example`), then the `DSH_COST_VM_HOST` / `DSH_COST_VM_USER` / `DSH_COST_VM_KEY` environment variables |
| `dsh-cost-live-watch.cmd` | Rebuild a standalone HTML file in the background every 20 s for `file:///` |

> macOS / Linux: same commands, replace the `.cmd` files with `node bin/dsh-cost-live.mjs`.

## Install packages and the four topologies

CI builds four archives for setups that should not start from a source checkout: Windows only, Linux only, and two cross-platform packages for a Windows host plus a Linux VM, with the single backend and dataset on either Windows or the Linux VM. Every archive ships launchers, examples and install notes; Node.js 22.15+ is still a prerequisite, and the package never changes a firewall, service or scheduled task. See [docs/INSTALL.md](docs/INSTALL.md) for data ownership, the cross-machine SSH tunnel, manual snapshot collection and troubleshooting (Chinese: [docs/INSTALL.zh.md](docs/INSTALL.zh.md)).

---

## Three run modes

| Mode | Command | Behaviour | Best for |
|---|---|---|---|
| **Local HTTP server (recommended)** | `node bin/dsh-cost-live.mjs` | The page pulls `/api/fragment` every 20 s and updates in place without losing scroll or expansion state | Leaving it open |
| **file:/// + background rebuild** | `node bin/dsh-cost-live.mjs --watch` | Atomically rewrites `out/dsh-cost-live.html` every 20 s; the page reloads itself | When only `file:///` is available |
| **One-shot snapshot** | `node bin/dsh-cost-live.mjs --once --out out/snapshot.html` | Renders a static page and exits | Archiving, sharing |

Common flags:

```powershell
node bin/dsh-cost-live.mjs --port 8080 --interval 10      # different port, 10 s refresh
node bin/dsh-cost-live.mjs --model deepseek --no-open     # DeepSeek sessions only
node bin/dsh-cost-live.mjs --top 10 --all                 # top 10 by cost (including empty sessions)
node bin/dsh-cost-live.mjs --host 0.0.0.0                 # LAN access (no auth, be careful)
```

A busy port is bumped by one automatically; `--interval` has a 5 s floor. See
[`LIVE.md`](LIVE.md) for the full option list.

---

## Split deployment: statistics on a VM, the host only pushes

The dashboard does not have to run next to DSH. Put "statistics + official sync" on an
always-on VM (or a small box) and let the host push; both machines then open the same page
through their own address:

```text
host                                            VM / small box
~/.dsh/sessions + storages/session_projcache ──20 s incremental SSH push──▶ ~/.dsh-host   ┐
~/.dsh/.credentials.yaml ──only OPENCODE_GO_API_KEY──▶ ~/.dsh-push/credentials.yaml        │
official usage archive (seeded once on first migration)──────────────▶ ~/.opencode-usage  ├─▶ scan / price / render
the VM's own ~/.dsh ───────────────────────────────────────────────────────────────────────┘   HTTP 0.0.0.0:4173
opencode.ai console ──VM polls every 60 s──▶ ~/.opencode-usage/requests.jsonl (official USD overlay)
```

- The VM runs two things: `node bin/dsh-cost-live.mjs --sources config/sources.json --host 0.0.0.0 --port 4173`
  and `node tools/opencode-sync.mjs --config config/official.json --loop`. `sources.json` points at two homes:
  `{"label": "host", "home": "~/.dsh-host"}` and `{"label": "vm", "home": "~/.dsh"}`.
- The host only pushes: session logs (Windows `tar` + `scp`, 20 s increments, only files whose mtime changed),
  a minimal credentials file containing just `OPENCODE_GO_API_KEY` (0600), and the archive seed on first migration.
  The host never reads logs, prices anything, or syncs the console.
- URLs: `http://127.0.0.1:4173/` inside the VM, `http://<vm-ip>:4173/` from the host (private network only).
- Autostart and self-healing: the VM uses cron (`@reboot` plus a 2-minute watchdog) — if `/api/health` fails it
  restarts the server, and if the archive's `lastSyncAt` is older than 15 minutes it restarts the sync loop;
  the host registers its push loop as a logon task (or you just double-click the launcher).
- Nothing on the host shows a window: the task action is `wscript.exe //nologo //B "<repo>\tools\launch-hidden.vbs" "<repo>\tools\ensure-host-sync.ps1"`,
  and every console child inside the scripts goes through the CREATE_NO_WINDOW launcher in `tools\hidden-launch.ps1`.
  Root cause, rollback and regression tests: [docs/host-sync-windowless.md](docs/host-sync-windowless.md).
- The sync loop's `fetch` has a 30 s timeout, and the lock file is validated through `/proc/<pid>/cmdline` so
  "process alive but idle" and "pid reused after a restart" cannot wedge it.
- Every host-side upload is bounded: the push loop waits for it with `-TimeoutSeconds`, a timeout takes the
  failure path with backoff, and the timeout reclaims the whole process tree (`ssh.exe` / `scp.exe`) instead of
  only the direct child — the hanging connection is exactly what used to fool the watchdog through the mutex.
- Heartbeat watchdog: the push loop writes one heartbeat line per iteration (its own pid and start time) and
  `tools/vm-dashboard.ps1` judges liveness between the SSH forward's wait slices — a fresh heartbeat is left alone;
  only when it is older than "upload bound + interval + margin" **and** the mutex is still held does the supervisor
  verify pid, start time and command line, kill that tree and restart. Nothing happens during the startup grace or
  the restart backoff, so a permanent failure cannot turn into a restart storm. The thresholds come from
  `Get-HeartbeatPolicy` and always stay above the upload bound. Timeline, wiring and rollback:
  [docs/host-sync-watchdog.md](docs/host-sync-watchdog.md).

> The older host-side pull mode (`tools/sync-vm-dsh.ps1` + `.dsh-vm/`) is still supported when you just want
> both machines' data on one box.

---

## Legacy mode: pull the VM's logs to the host (optional)

When the host and an Ubuntu VM each run DSH, the dashboard can read both without shipping logs
to any external service:

1. **Start the dashboard** (the launcher also starts the VM sync loop and reuses an existing one,
   so no second window is opened):

   ```powershell
   dsh-cost-live.cmd
   # or: node bin\dsh-cost-live.mjs --sources config\sources.json
   ```

   A sync window appears next to it and pulls the VM's `~/.dsh` every 20 s. It is independent of the
   dashboard window: closing the dashboard leaves it running, and you can reopen it on demand:

   ```powershell
   dsh-cost-vm-sync.cmd
   # once: powershell -ExecutionPolicy Bypass -File tools\sync-vm-dsh.ps1
   ```

`config/sources.json` defines the sources; `home` accepts `~` and relative paths (relative to that JSON file):

![Host + VM merged](assets/preview-multi.png)

```json
{
  "sources": [
    { "label": "host", "home": "~/.dsh" },
    { "label": "VM", "home": "../../.dsh-vm" }
  ]
}
```

- Only `sessions/` and `storages/session_projcache/` are copied, incrementally; the mirror defaults to
  `.dsh-vm/`, which is already in `.gitignore`.
- When the VM is off the sync script skips the round and retries every 60 s; the dashboard keeps showing host
  data and flags "source unavailable" at the top.
- Session rows carry a "host / VM" label; cards, the model summary, session counts and the daily view are
  merged across both sides.
- The CLI supports it too: `node bin\dsh-cost.mjs --sources config\sources.json`, or
  `--source host=~/.dsh --source VM=F:\...\.dsh-vm` for an ad-hoc run.
- The VM address, user, private key and remote DSH directory are parameters of `tools/sync-vm-dsh.ps1`
  (`-VmHost` is required, the rest have defaults).

---

## Official usage: the OpenCode console log (opencode-go)

When DSH runs through `opencode-go`, local logs can only estimate tokens — the real bill lives in the
OpenCode console (`opencode.ai/console`). The dashboard prefers the console numbers by default and keeps
the local estimate only as a backup:

- **Official API**: `GET https://opencode.ai/console/api/request-logs?category=inference`; every row carries
  `sessionID` (the upstream `x-opencode-session`), `inputTokens / outputTokens / cacheReadTokens / cacheWriteTokens`
  and `cost` (USD), so rows map onto DSH sessions exactly.
- **The upstream keeps 30 days**: the response's `retentionDays` is the retention. `tools/opencode-sync.mjs`
  pulls incrementally every 60 s and appends to `.opencode-usage/requests.jsonl` (append-only, de-duplicated by
  request `id`), so the full history survives locally.
- **Strictly official billing**: `opencode` / `opencode-go` sessions are billed **only** from the console;
  the CNY table in `config/pricing.json` does not participate at all (see `OFFICIAL_PROVIDERS` in
  `src/pricing.mjs`). With official rows the session is replaced wholesale in USD
  (`priceKey = opencode-official`, cost = official `cost`, never converted); without them the row shows
  "pending console" and costs 0 — it **never** falls back to a CNY estimate; once the sync catches up it
  turns into a `$` amount. Sessions that mix other providers keep their local CNY numbers and are never
  half-overwritten.
- **opencode and opencode-go are one service**: DSH records whichever route the request took, but the models
  and the bill are identical, so the model summary, session detail and daily detail fold both into a single
  `opencode` row (`canonicalProvider` in `src/pricing.mjs`).
- **Page hints**: the header shows "official usage: N sessions…" for the covered ones and "pending console:
  N sessions…" for opencode sessions with no archived request yet. The CLI's COST column and model detail show
  the same "pending console" marker.
- **Two currencies, never converted**: official costs stay in USD (`costMicroUsd`), the local table stays in CNY;
  sessions, models, days and totals all carry both and render as `￥N1+$N2`, summing only within a currency.
  Ordering alone uses a fixed constant to put both in one queue (`SORT_USD_TO_CNY`, never part of a sum).
- **Console cross-check**: the sync also records the console's `/usage/cost-by-day` (UTC days) and the page
  shows "official (UTC day): today / 7 days / 30 days". The dashboard itself splits by **local time zone**, eight
  hours away from the console window — the gap is most visible on short windows like 7 days, and these two lines
  explain it.
- **Official cache saving in USD**: `usdRates` in `config/official.json` (USD per 1M tokens fitted to the official
  bill) is used only for "how much the cache saved": `cacheReadTokens × (input − cacheRead)`. A missing model
  scores 0; the CNY table is never applied to official sessions.
- **A refused credential is explained**: the sync separates 401 / 403 / 429 / 5xx and stores the latest failure in
  the archive's `state.json` (`lastError`). When the archive is stale the page names the permission problem (scope and
  workspace) instead of the generic "the sync loop may have stopped", and the loop backs off to five minutes on
  401/403 instead of retrying every minute. A 403 means this key lacks the permission or scope to read usage (the
  workspace it is bound to matters too): **a key with enough permission does read it**, so check with `--check-auth`
  before replacing the credential instead of assuming no key can read. A server-side watchdog can read the same
  `lastError`: skip restarting a refused sync loop while a 401/403 is younger than 30 minutes (`vm/ensure.sh` does
  exactly that) instead of restarting it every two minutes.
- **Config** `config/official.json`: `store` (archive directory), `providers`, and `credentials`
  (`OPENCODE_GO_API_KEY` from `~/.dsh/.credentials.yaml` by default; an environment variable of the same name wins).

```powershell
node tools\opencode-sync.mjs --stats     # archive overview: rows, sessions, time range, USD total
node tools\opencode-sync.mjs             # one incremental sync
node tools\opencode-sync.mjs --loop      # sync every 60 s; dsh-cost-live.cmd starts it automatically
node tools\opencode-sync.mjs --check-auth # ask the console one question: may this key read usage? (writes nothing)
node bin\dsh-cost.mjs --no-official      # ignore the archive for a run (opencode stays "pending", never CNY)
```

`dsh-cost-live.cmd` calls `tools\ensure-host-sync.ps1`, which starts both background loops — the VM mirror
and the OpenCode log sync — and reuses whichever is already running (lock files `out\vm-sync.pid` /
`out\opencode-sync.pid`).

`tools\ensure-host-sync.ps1` is idempotent: run it by hand or schedule it to heal a loop that died (a dead loop
comes back within one period; an archive that has not moved for 10 minutes gets a WARN in `out\ensure-sync.log`):

```bat
schtasks /Create /TN DSH_CostLive_SyncKeepAlive /SC MINUTE /MO 5 /F ^
  /TR "wscript.exe //nologo //B ""<repo>\tools\launch-hidden.vbs"" ""<repo>\tools\ensure-host-sync.ps1"""
```

Do **not** schedule `powershell.exe -WindowStyle Hidden` directly: it still creates a console, which shows up as a
window when Windows Terminal is the default terminal. Task actions go through `launch-hidden.vbs` (wscript host), and
every console child the scripts start goes through the repo's own `tools\hidden-launch.ps1` launcher, so a deployment
does not have to add files of its own. Deployment, rollback and regression tests:
[docs/host-sync-windowless.md](docs/host-sync-windowless.md).

---

## Using the page

- **Time range**: four buttons at the top. Switching recomputes the four cards and the model summary, and
  re-paginates the **filtered** detail list; a historical session without `createdAt` is never hidden
  (better to show more than to hide real spend).
- **By session / By day**: a view toggle at the top. By session filters whole sessions by `createdAt`; by day
  buckets each **sample time** into a local calendar day, so one session can appear on two days, and cards plus
  the model table switch to sample totals — this answers "how much did today actually cost". In the by-day view
  Today / 7 days / 30 days are calendar days (including today) in the local time zone.
- **English UI**: use the “中文” / “English” link in the page header, or add `?lang=en` to the URL; the server also honours the browser's `Accept-Language`. All 界面 strings live in `src/i18n.mjs`, and the two dictionaries must stay identical (`npm run check:i18n`).
- **Daily folding**: the by-day table shows the latest seven days first; older days sit behind a “Show more (N more days)” button that **reveals seven more days per click**, and a “Show less” button collapses straight back to the latest week at any time; the state survives refreshes and view switches.
- **Session detail**: five rows by default. Click any row to expand its per-model detail, per-turn subtotals and
  every billed sample.
- **Bottom-right panel**: connection state, data timestamp, countdown to the next refresh, total cost / sessions /
  tokens; buttons "Refresh / Pause", shortcuts **R** to refresh and **P** to pause. The countdown pauses while the
  tab is in the background.
- **Status meanings**: green "live", grey "paused", red "disconnected", amber "snapshot not updated".
- Below 820 px the time-range bar is hidden; below 640 px the panel goes full width.

---

## Data and pricing

### Where the data comes from

```text
~/.dsh/sessions/<encoded workspace>/<session-id>/session.v4.jsonl.zstd
        │  multi-frame zstd (one frame per append) → frame-by-frame decompress → JSONL events
        ▼
session header / session/title / request.header / assistant.message / llm.retry-started ...
        │  fold: a later sample of the same step replaces the streamed one; a retry is billed separately
        ▼
four token buckets + per-sample provider/model/time → priced by the model table (micro-CNY, rounded)
```

- DSH data directory precedence: `--sources` / `--source` → `--home` → `$DSH_HOME` → `~/.dsh`; with several
  sources every session carries its origin label.
- A subagent is a separate session (own log, own invoice); the page labels it "subagent" and sorts it after its
  parent session, while a main session is labelled "main session".
- A subagent also shows **its direct parent session's title** (never the root session and never the session id). The
  parent may be outside the active range, `--model`/`--workspace`/`--top`, or the current page, so the name is
  resolved from the complete session set of the **same source** and never crosses into another DSH home; a missing
  parent or an empty title renders "parent session name unavailable".
- The projection cache `~/.dsh/storages/session_projcache/sessions/<id>.json` is only used for run state, titles
  and `--verify`; amounts are always recomputed from the log.

### The by-day cost view

Both the HTML report and the live page offer the "by session / by day" toggle (stored in
`localStorage["dsh-cost-view"]`):

![By-day cost view (demo data, Today)](assets/preview-daily.png)

- **By session** (default): sessions fall into the range by `createdAt` and each row shows its full cost;
  running sessions sort first.
- **By day**: every billed sample is placed on a local calendar day by **its own `event.time`**; a session that
  crosses midnight appears on two days, each carrying only that day's tokens and cost. The cards ("total cost /
  total tokens / cache read / price per million tokens") and the model summary switch to the same sample totals,
  so `Today` really is "how much today cost".
- Ranges in the by-day view are calendar days: Today = today, 7 days = today plus the previous six, and so on;
  boundaries follow the local time zone. Samples without a timestamp only appear in the "unknown date" row under
  All time and are never silently dropped.
- The daily buckets always add up to the session totals: splitting changes no amount and double-bills nothing.
- Expanding a day labels every session row "main session / subagent"; a subagent shows its direct parent's name even
  when the parent falls on another day (or was filtered out by the active range).

### Price table

The dashboard no longer prints a rate table inline: its price section is **one link per provider**, and each
link opens a separate page on the same origin in a new tab (`target="_blank" rel="noopener noreferrer"`; the link
carries only the provider id, never a session id, title or workspace). A live page swaps its body every 20 seconds
and rebuilds the links with it, so they keep working; `--once` / `--watch` and `dsh-cost report --format html`
write `pricing-<id>.html` companion pages next to the report and switch the links to relative paths:

| Provider | Price page | Basis |
|---|---|---|
| `aicodemirror1` | `/pricing/aicodemirror1` | four groups: USD quotes × a fixed factor → CNY |
| `codex` (incl. `openai` / `host-codex`) | `/pricing/codex` | OpenAI USD list price, see the next section |
| `opencode` (incl. `opencode-go`) | `/pricing/opencode` | console bill in USD, no fixed card |
| `deepseek-account` (old `deepseek` links 302 here) | `/pricing/deepseek-account` | official CNY list price, peak/off-peak, read from the effective table |

**AICodeMirror (`aicodemirror1`)** rates live in [`config/aicodemirror-pricing.json`](config/aicodemirror-pricing.json)
as **USD per 1,000,000 tokens** and are booked in CNY: `CNY = USD × the group factor`, converted per bucket and
rounded to 6 decimals.

| Group | Factor | Published tiers |
|---|---:|---|
| ClaudeCode | 1.15 | standard ≤272K (`claude-haiku-5-5`: ≤100K); `claude-haiku-5-5` long tier >100K |
| Codex | 0.50 | standard ≤272K / long >272K |
| Gemini | 0.94 | a single tier (no cache-write column) |
| Grok | 0.43 | standard ≤200K / long >200K |

- **30 models / 43 tiers** (13 of them long-context): 13 Claude + 8 Codex + 5 Gemini + 4 Grok.
- The tier is chosen from **one request's prompt total** (uncached input + cache write + cache read), not from a
  session total; the long tier only starts strictly above the threshold. A lone bounded tier still bills a longer
  request at that rate, but the row is marked as an estimate instead of being reported as free.
- `claude-haiku-5-5` follows the **user-confirmed** split at 100K: **standard up to 100K, long above 100K**.
  The public endpoint `https://www.aicodemirror.ai/api/model-pricing` still prints standard "≤272K" and long ">100K";
  the user confirmed 272K is wrong, so the card applies the correction and treats that endpoint text as stale. The
  model no longer overlaps and the overlap badge disappears for it.
- The generic guard stays: any genuinely overlapping tiers are still never guessed — they remain unpriced/pending
  (cost 0 plus a warning) with both tiers shown side by side on the price page.
- Gemini / Grok publish no cache-write column: the page shows `—`, billing falls back to that group's input rate,
  and the row is marked as an estimate whenever those tokens are actually used.
- Only `aicodemirror1` is priced from this card; the same model id on another provider keeps its own table.
- DeepSeek billing and the official sync are unchanged; the dashboard still prints no unit price, and its
  **current** CNY rates live only on `/pricing/deepseek-account`.

The fallback table below still applies (DeepSeek, unlisted models, and providers without a card); the dashboard
does not inline those numbers, and only the DeepSeek page expands its two tiers from the effective configuration. The default table lives in [`config/pricing.json`](config/pricing.json) in
**CNY per 1,000,000 tokens**. It only estimates CNY for **non**-opencode providers without a dedicated card;
`opencode` / `opencode-go` are always billed in USD from the console, as described above:

| Model | Input (uncached) | Output | Cache write | Cache read |
|---|---:|---:|---:|---:|
| `claude-sonnet-5-5` | 2.3 | 11.5 | 2.875 | 0.23 |
| `deepseek-v4.1-flash` (off-peak) | 1 | 4 | 1 | 0.02 |
| `deepseek-v4.1-flash` (peak) | 2 | 8 | 2 | 0.04 |

The DeepSeek two-tier rows come from the official CNY price list
(<https://api-docs.deepseek.com/zh-cn/quick_start/pricing/>, read 2026-11-27): off-peak cache hit 0.02 /
cache miss 1 / output 4, with peak exactly double. They previously carried the USD figures from the English
version of that same table (0.003 / 0.15 / 0.6), so a CNY bill was charged 3/20 of the real price — an
undercount of about 6.7x. The official rule also skips Chinese public holidays inside weekday peak hours,
but this table only honours the dates listed in `peakHours.holidays` (empty by default), so by default the
tier follows weekday windows and weekends only.

`/pricing/deepseek-account` renders both tiers from that same configuration: per 1M tokens, off-peak cache
miss 1 / cache hit 0.02 / output 4 and peak 2 / 0.04 / 8, with cache write marked as billed at the cache-miss
rate. The page cites the official source and states the actual coverage of the local `peakHours` (empty
`holidays` by default, so holidays are not detected automatically). The dashboard itself keeps one provider link.

```text
cost = (uncached input × input + output × output + cache write × cacheWrite + cache read × cacheRead) / 1e6
```

- The two-tier tariff is selected by **each sample's own timestamp**, and a session that crosses the boundary is
  priced in two parts; a sample without a timestamp takes the off-peak rate (never inflated).
- Default peak windows: `Asia/Shanghai`, Monday to Friday, `[09:00,12:00)` and `[14:00,18:00)` (left-closed,
  right-open); weekends and the dates in `peakHours.holidays` are priced off-peak.
- For DeepSeek `cacheWrite` equals `input` (a reported cache write is charged as an uncached input); models such
  as `deepseek-v4.1-flash` have **no cache write**, so `cacheWriteTokens` is always 0, that term is multiplied by
  zero and never double-counts the input.
- Unpriced models still contribute tokens with a zero cost and are listed at the top of the page and in
  `unpricedModels` in the JSON.
- Costs are **estimates from configured unit prices** — no batch discounts, tier pricing or refunds — and are not
  an invoice.

Custom tables: edit `config/pricing.json`, or pass `--pricing my-pricing.json`. Model lookup goes exact id →
strip provider prefix → strip date suffix → alias → longest `*` prefix. Adding a model is one entry in
`models`; no code change.

### USD price table (providers billed in dollars, e.g. codex)

Some providers are billed from the OpenAI API list price in USD, for example `codex`. They are configured in
[`config/usd-pricing.json`](config/usd-pricing.json) in **USD per 1,000,000 tokens**:

| Model | Input (uncached) | Output | Cache write | Cache read |
|---|---:|---:|---:|---:|
| `gpt-6.1-sol` | 2 | 10 | 2.5 | 0.1 |
| `gpt-6.2-sol` | 2 | 10 | 2.5 | 0.1 |
| `gpt-6.2-astra` | 8 | 40 | 10 | 0.4 |
| `gpt-6.3-astra` | 8 | 40 | 10 | 0.4 |
| `gpt-6-luna` | 0.1 | 0.5 | 0.125 | 0.01 |

- `providers` lists the providers covered by this table; matching rows record USD only (`costMicroCny` stays 0)
  and use `priceKey = usd-<model>`, so they join the USD side of "Token均价" just like CNY rows do on theirs.
- Several routes of the same service fold into one row: `codex` / `openai` / `host-codex` → `codex`,
  `opencode` / `opencode-go` → `opencode` (`canonicalProvider` in `src/pricing.mjs`).
- The long-context surcharge from the official price list (2× input / 1.5× output above 272k prompt tokens) is
  not modelled. The two `gpt-6.2` rows therefore carry only their standard (≤272K) rates; their >272K rows
  (`gpt-6.2-sol` 4 / 15 / 5 / 0.2, `gpt-6.2-astra` 16 / 60 / 20 / 0.8) are not folded into one blended number, so
  a request above the threshold is billed low.
- Source: the OpenRouter model catalog (2026-11-11); both `gpt-6.2` rows were re-verified on 2026-11-19 against
  the OpenRouter OpenAI standard endpoint and the public AICodeMirror `model-pricing` API, field for field.
- `gpt-6.3-astra` carries the same four rates as `gpt-6.2-astra` (8 / 40 / 10 / 0.4) because the project
  owner specified identical pricing; it keeps the standard tier only, has no long tier of its own, and is a
  user-specified copy that was not independently verified against an official price list.
- Custom table: `--usd my-usd-pricing.json`; a missing file simply means "no USD table" and is not an error.

---

## API

Server mode exposes three read-only endpoints:

| Path | Content |
|---|---|
| `GET /api/fragment` | Latest report HTML fragment plus `generatedAt` / `summary` / `intervalMs` / `stale` |
| `GET /api/report` | The same full JSON as `dsh-cost report --format json` |
| `GET /api/health` | Liveness, scan count, duration, last error and the current summary |

```powershell
Invoke-RestMethod http://127.0.0.1:4173/api/health | Format-List
(Invoke-RestMethod http://127.0.0.1:4173/api/report).summary
```

---

## Command line (same core)

```powershell
node bin/dsh-cost.mjs                              # session overview
node bin/dsh-cost.mjs models                       # print the price table (tiers and aliases included)
node bin/dsh-cost.mjs session <id|prefix> --steps    # one session in detail
node bin/dsh-cost.mjs --model deepseek             # filter by model
node bin/dsh-cost.mjs --since 2026-10-01 --priced-only
node bin/dsh-cost.mjs report --format html --out out/report.html
node bin/dsh-cost.mjs report --format csv  --out out/report.csv
node bin/dsh-cost.mjs --json                       # machine readable
node bin/dsh-cost.mjs --verify                     # reconcile against DSH's tokenUsage projection
```

| Option | Meaning |
|---|---|
| `--home <dir>` / `--pricing <file>` | Single data directory / custom price table |
| `--source <label=dir>` / `--sources <file>` | Add a source (repeatable) / read several sources from JSON |
| `--workspace <text>` / `--model <text>` | Filter by workspace directory name / model substring |
| `--since` / `--until` | Session creation range (`YYYY-MM-DD` or ISO) |
| `--top <n>` / `--priced-only` / `--all` | Top N by cost / billed sessions only / include empty sessions |
| `--format table\|json\|csv\|html` / `--out` | Output format and destination |
| `--verify` / `--verbose` | Projection check / warnings on stderr |

Exit codes: `0` success, `1` no data or runtime failure, `2` bad arguments.

---

## Project layout

```text
DSH_CostLive/
├─ bin/
│  ├─ dsh-cost.mjs            # CLI entry point
│  └─ dsh-cost-live.mjs       # live dashboard entry (server / --watch / --once)
├─ config/pricing.json        # price table (off-peak / peak / aliases)
├─ config/sources.json        # sources: host ~/.dsh + VM mirror .dsh-vm
├─ src/
│  ├─ pricing.mjs             # table normalization, model matching, peak tiers, micro-CNY arithmetic
│  ├─ provider-pricing.mjs    # provider card: normalization, tier pick, CNY = USD x factor
│  ├─ pricing-pages.mjs       # provider price pages (same-origin /pricing/<id> and static companions)
│  ├─ engine.mjs              # event fold → billed samples and four-bucket aggregation
│  ├─ sessions.mjs            # session discovery, log reading, projection cache
│  ├─ sources.mjs             # host/VM source resolution and labels
│  ├─ zstd.mjs                # multi-frame zstd decompress (Node only decodes the first frame)
│  ├─ activity.mjs            # running / subagent detection and ordering
│  ├─ lineage.mjs             # parent-session name resolution (session- prefix, per-source isolation)
│  ├─ time-range.mjs          # four ranges + by-day runtime (shared by Node and the page)
│  ├─ report-data.mjs         # session records, daily aggregation, dataset, CSV
│  ├─ report-text.mjs         # terminal tables / detail / price list
│  ├─ report-html.mjs         # self-contained HTML report (inlined CSS/JS)
│  ├─ live.mjs                # live document / fragment / atomic write
│  ├─ live-server.mjs         # local HTTP server: page, APIs and /pricing/<id>
│  └─ live-client.js          # browser side: polling, folding, ranges, scroll restore
├─ test/                      # node:test, 17 files, 175 cases + the Windows regression test
├─ tools/make-demo-home.mjs   # synthetic demo data generator
├─ tools/sync-vm-dsh.ps1      # incremental ~/.dsh → .dsh-vm sync from a VMware VM
├─ tools/vm-sync-snapshot.sh  # VM-side incremental packer
├─ tools/hidden-launch.ps1    # windowless launcher (CREATE_NO_WINDOW), mutex probe, retry ramp
├─ tools/launch-hidden.vbs    # console-free scheduled-task entry point (wscript)
├─ docs/                      # architecture, DSH token accounting research, development notes
├─ assets/preview*.png        # screenshots (session view / by-day view, demo data)
├─ LIVE.md                    # complete live-dashboard guide
├─ tools/ensure-host-sync.ps1 # idempotent watchdog for both sync loops (pid lock + heartbeat)
├─ dsh-cost-live.cmd          # Windows launcher: HTTP server (host + VM) and sync startup
├─ dsh-cost-vm-sync.cmd       # Windows launcher: continuous VM data sync
└─ dsh-cost-live-watch.cmd    # Windows launcher: background HTML rebuild
```

There are no runtime dependencies, so there is no `package-lock.json` and no `node_modules`.

---

## Tests

```powershell
npm test
```

| File | Cases | Coverage |
|---|---:|---|
| `pricing.test.mjs` | 12 | Table normalization, aliases, wildcards, peak tiers, micro-CNY precision, built-in table parity |
| `engine.test.mjs` | 15 | Streaming replacement, retries, four-bucket merge, zero usage, model switches, opencode pending |
| `compaction-usage.test.mjs` | 7 | Compaction summaries billed as their own call, two summaries under one turn/step both billed, summary route from the event, overflow attempt kept, streaming sample still replaced by its settlement, zero usage makes no row |
| `activity.test.mjs` | 8 | `openStep` authority, `turnBoundary` fallback, dual-channel subagent detection, stable three-bucket ordering |
| `time-range.test.mjs` | 22 | Range boundaries, missing dates, aggregation arithmetic, browser runtime, DOM events, storage fallbacks, HTML integration |
| `daily.test.mjs` | 11 | Midnight split, unknown-time bucket, calendar boundaries, daily de-duplication, by-day DOM and storage |
| `billing.test.mjs` | 16 | Per-payment periods and expiry days, same-day/early/late renewals and gaps, month-end and leap-year clamping, cross-year, range filtering and totals, time zone, legacy configs, settings UI and API |
| `live.test.mjs` | 6 | Collection/filtering, template splitting, atomic writes, HTTP API |
| `opencode-usage.test.mjs` | 17 | Official row normalization, de-duplication, session overlay, window totals, cache saving, 401/403 hints, `--check-auth` |
| `i18n.test.mjs` | 5 | Locale tags, placeholder substitution, identical key sets and placeholders per locale |
| `sources.test.mjs` | 3 | Multi-source parsing, host+VM merge, degraded missing source |
| `sessions.test.mjs` | 2 | Session discovery and reading |
| `zstd.test.mjs` | 2 | Multi-frame decompression, plain JSONL fallback |
| `parent-session.test.mjs` | 10 | Parent id normalization, per-source resolution, parent outside the range, nested parents, missing/untitled fallbacks, role markers in both views, HTML escaping, dataset fields |
| `provider-pricing.test.mjs` | 22 | Full AICodeMirror transcription (30 models / 43 tiers), four factors, provider isolation, 272K/200K and cache-bucket boundaries, ambiguous overlap, no double booking, price pages/links/static companions/escaping |
| `deepseek-tariff.test.mjs` | 8 | Official CNY two-tier rates, alias resolution, peak boundaries and holidays, cache read/write billing, opencode official basis untouched |
| `deepseek-page.test.mjs` | 9 | One DeepSeek page (`/pricing/deepseek-account`), legacy `deepseek` 302 keeping `lang`, page numbers from the same source as billing, official source and actual holiday coverage, static companion plus forwarding stub, zh/en rendering |
| `snapshot.test.mjs` | 5 | Snapshot export/import round-trip, newer files kept, path traversal refused, dry-run, output overwrite guard |
| `packaging.test.mjs` | 4 | Package allowlist, launcher line endings, token/local-path scan, session and credential exclusion |
| **Total (`npm test`)** | **184** | |

`npm run test:ps` adds 45 Windows-targeted regression cases: windowless start (GUI host + CREATE_NO_WINDOW),
argument quoting with spaces and quotes, the single-instance mutex, the offline retry ramp, the VBS entry point and
the missing-helper error text. See [docs/host-sync-windowless.md](docs/host-sync-windowless.md).

CI runs the same suite on Node 22 and Node 24 and the PowerShell regression test on `windows-latest`
(`.github/workflows/test.yml`). Node 22 still calls the test isolation switch `--experimental-test-isolation`,
so that job uses `npm run test:node22`.

---

## Development and maintenance

- README changes: `npm run check:readme` verifies that `README.md` and `README.en.md` have the same sections, code blocks, tables and images; CI runs it too.
- Price changes: only `config/pricing.json` (peak windows included); run `npm test` afterwards.
- Range semantics or boundaries: only `src/time-range.mjs` — Node tests and the browser share one source, so
  server and client can never drift apart.
- Page styling: `src/report-html.mjs` (report) and `LIVE_CSS` / `live-client.js` in `src/live.mjs` (the panel).
- Two hard rules: **filter first, paginate second**; **pick the tier per sample**.
- Module responsibilities, data flow and extension points: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md);
  DSH token accounting: [`docs/DSH-TOKEN-ACCOUNTING.md`](docs/DSH-TOKEN-ACCOUNTING.md);
  pitfalls and debugging commands: [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md).

---

## Privacy and security

- Reads local files only; the server binds to `127.0.0.1` by default, serves a page and JSON, and never executes
  anything from a request.
- The page shows session titles and workspace paths. With `--host 0.0.0.0` there is **no authentication**, so keep
  it on a trusted network.
- `demo-home/` and `out/` are generated and git-ignored; never commit real session logs or reports.
- The VM mirror copies only `sessions/` and `storages/session_projcache/` — no credential files such as
  `.credentials.yaml`; `.dsh-vm/` is git-ignored as well.

---

## FAQ

| Symptom | Fix |
|---|---|
| The window flashes and closes / "Node not found" | Install Node.js ≥ 22.15 and check `node -v` |
| Page shows "disconnected" | The server stopped; start it again and reload |
| Page shows "paused / snapshot not updated" | The background rebuild is not running; start `dsh-cost-live-watch.cmd` or press "Resume" in the panel |
| 0 sessions | Check that `--home` / `$DSH_HOME` / `~/.dsh/sessions` contains `session.v4.jsonl.zstd` files |
| Amounts differ from DSH | Run `node bin/dsh-cost.mjs --verify`; a running session's projection may lag, retry later |
| Peak price not applied | Use `--since` to check whether the samples fall inside a weekday peak window; 12:00 and 18:00 sharp are already off-peak |
| Official usage says "rejected by the console (HTTP 403)" | Run `node tools\opencode-sync.mjs --check-auth` first, then check the key's scope and workspace under Account › Personal API keys. A key with enough permission reads it fine; the archive keeps the last successful snapshot and retrying does not heal it |

More troubleshooting in [`LIVE.md`](LIVE.md).

---

## Documentation index

| Document | Content |
|---|---|
| [`LIVE.md`](LIVE.md) | Live dashboard: three modes, page behaviour, API, every flag, troubleshooting, security |
| [`docs/INSTALL.md`](docs/INSTALL.md) | Four install packages and topologies: setup, data ownership, SSH tunnel, snapshot collection, upgrade/uninstall, troubleshooting |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Data flow, module responsibilities, invariants, extension points |
| [`docs/DSH-TOKEN-ACCOUNTING.md`](docs/DSH-TOKEN-ACCOUNTING.md) | How DSH counts tokens (events, projections, replacement/retry rules) |
| [`docs/compaction-usage.md`](docs/compaction-usage.md) | Why compaction usage is billed separately, the fold rules, the gap against the official projection, and how to avoid double counting |
| [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) | Development notes: pitfalls, debugging commands, acceptance checklist, ideas |
| [`docs/host-sync-windowless.md`](docs/host-sync-windowless.md) | Windowless host→VM sync chain: root cause, call chain, task wiring, rollback, regression tests, measured evidence |
| [`docs/host-sync-watchdog.md`](docs/host-sync-watchdog.md) | Bounded host→VM uploads, process-tree cleanup, heartbeat watchdog: failure timeline, wiring and config, rollback, regression tests |

---

## License

[MIT](LICENSE) © 2026 4478sc
