# Sentia API (Cloudflare Worker)

A tiny serverless backend for the Sentia pilot. The website on GitHub Pages is static, so
anything that needs a secret key or a place to store data lives here:

| Endpoint | What it does | Who can call it |
| --- | --- | --- |
| `GET /health` | Shows which features are switched on (never shows keys) | Anyone |
| `GET /quote?symbols=AAPL,SPY` | Real stock quotes: Finnhub first, Yahoo Finance as a backup | The Sentia site (and localhost) |
| `POST /feedback` | Saves a feedback message (and optionally posts it to Discord/Slack) | The Sentia site |
| `GET /feedback/list` | Lists saved feedback, newest first | **Only you** (admin token) |
| `POST /event` | Adds anonymous usage counts to daily totals (opt-in in the app) | The Sentia site |
| `GET /stats?days=7` | Daily usage totals | **Only you** (admin token) |
| `POST /coach` | AI coach answer, streamed (OpenAI or Anthropic) | The Sentia site |

Every feature is optional. Missing a key? That feature politely says "not configured" and the
app falls back (demo prices, built-in coach, email/GitHub feedback links).

---

## Deploy it (free tier, about 15 minutes)

You need: a computer with [Node.js 20+](https://nodejs.org) installed, and a terminal
(Terminal on Mac, PowerShell on Windows). Every command below is typed from **this `worker`
folder** (`cd worker`).

### 1. Create a free Cloudflare account
Go to <https://dash.cloudflare.com/sign-up>, sign up, and verify your email. No credit card is
needed for the free Workers plan.

### 2. Install the tools and log in
```bash
npm install
npx wrangler login
```
A browser window opens; click **Allow**. (Wrangler is Cloudflare's command-line tool.)

### 3. Create the storage (KV namespace)
```bash
npx wrangler kv namespace create SENTIA_KV
```
It prints something like `id = "0f2a…"`. Open `wrangler.toml`, find
`id = "REPLACE_WITH_YOUR_KV_NAMESPACE_ID"` and paste your id between the quotes. Save.

### 4. Add your secrets (keys)
Each command asks you to paste the value, then press Enter. Nothing is shown on screen; that's normal.

```bash
# Real stock prices — free key from https://finnhub.io/register
npx wrangler secret put FINNHUB_API_KEY

# AI coach — pick ONE provider
npx wrangler secret put OPENAI_API_KEY        # from https://platform.openai.com/api-keys
# or
npx wrangler secret put ANTHROPIC_API_KEY     # from https://console.anthropic.com

# Your private password for reading feedback/stats (make it long and random, 16+ characters).
# Tip: run  node -e "console.log(crypto.randomUUID()+crypto.randomUUID())"  and paste the result.
npx wrangler secret put ADMIN_TOKEN

# Optional: get each feedback message in Discord or Slack (an "incoming webhook" URL)
npx wrangler secret put FEEDBACK_WEBHOOK_URL
```

If you use Anthropic instead of OpenAI, also open `wrangler.toml` and change
`COACH_PROVIDER = "openai"` to `COACH_PROVIDER = "anthropic"`.

### 5. Deploy
```bash
npx wrangler deploy
```
It prints your API address, e.g. `https://sentia-api.<your-subdomain>.workers.dev`. Copy it.
The same deploy attaches `https://api.sentiacoach.com` when the sentiacoach.com zone is on this Cloudflare account.

### 6. Check it works
Open these in your browser (replace the address):
- `https://sentia-api.<you>.workers.dev/health` → shows `"ok": true` and which features are on.
- `https://sentia-api.<you>.workers.dev/quote?symbols=AAPL,SPY` → real prices.

Then follow **PILOT_SETUP.md** (in the main folder) to connect the website to it.

---

## Settings you can change (`wrangler.toml` → `[vars]`)

Accounts add three optional ones: `GOOGLE_CLIENT_ID`, `APPLE_SERVICES_ID` and `APPLE_BUNDLE_ID` (see "Accounts" below). They are **not** in `wrangler.toml`: set them in the Cloudflare dashboard (Worker → Settings → Variables) or with `npx wrangler secret put NAME`, so a deploy (which uses `keep_vars = true`) never blanks them. `GOOGLE_CLIENT_ID` may hold several comma-separated client ids (e.g. web + a future native app).

| Setting | Default | Meaning |
| --- | --- | --- |
| `ALLOWED_ORIGINS` | GitHub Pages, `https://sentiacoach.com`, `https://www.sentiacoach.com` | Websites allowed to use the API (comma-separated). Localhost and the mobile app origins are always allowed. |
| `COACH_PROVIDER` | `openai` | `openai` or `anthropic`. |
| `COACH_MODEL` | *(empty)* | Leave empty for the cheap defaults: `gpt-6-luna` (OpenAI) or `claude-haiku-5-5` (Anthropic). |
| `COACH_DAILY_LIMIT_FREE` | `5` | AI questions per day on the **Free** plan (per account; per network for guests). |
| `COACH_DAILY_LIMIT_PAID` | `200` | Fair-use ceiling per account per day on **Base / Elite** ("unlimited"). |
| `COACH_MODEL_ELITE` | *(empty)* | Stronger model for **Elite** accounts (same provider as `COACH_PROVIDER`). Empty = the standard model with longer answers. |
| `COACH_DAILY_LIMIT_PER_IP` | `30` | Free-plan guard: AI questions per network per day (stops one person making many free accounts). |
| `COACH_DAILY_LIMIT_TOTAL` | `2000` | Free-plan AI questions per day for the whole site (your cost ceiling; paying accounts aren't counted; guests get at most half). Shown as `siteLimit` / `guestSiteLimit` on `GET /coach/usage`. |
| `SYMBOL_ALLOWLIST` | *(empty)* | Optional list of tickers `/quote` will accept. Empty = any normal US ticker. |
| `VAPID_SUBJECT` | *(unset)* | Only for background price alerts: `mailto:you@example.com`. |

Using a **custom domain** for the website? Add it to `ALLOWED_ORIGINS`, e.g.
`ALLOWED_ORIGINS = "https://christiandemarco447267-dotcom.github.io,https://sentia.example.com"` (see CUSTOM_DOMAIN.md).

Run `npx wrangler deploy` again after editing.

## Ticker search (`/search`)
`GET /search?q=apple` returns up to 10 US stocks/ETFs (`{ "results": [{ "symbol": "AAPL", "name": "APPLE INC" }] }`)
for the app's ticker autocomplete. It uses Finnhub's symbol search, so it needs `FINNHUB_API_KEY`; without
it the endpoint answers 503 and the app quietly keeps using its built-in ticker list. Results are cached
for 10 minutes and count toward the same 50/min Finnhub budget as quotes. Nothing to configure.

## Background price alerts (optional, off by default)
Out of the box, Sentia shows phone notifications for price alerts **only while the app is open or was
recently open** (Settings → Phone notifications). To also notify people when the app is fully closed,
the Worker can send **Web Push** messages. It stays off until you do all of the steps below, and the
website only shows the "Background alerts (beta)" switch once both halves are configured.

1. **Make a VAPID key pair** (identifies your server to Apple/Google/Mozilla push services):
   ```bash
   npx web-push generate-vapid-keys --json
   ```
   (Any VAPID generator works; you need the base64url *public* key, 87 characters, and *private* key, 43.)
2. **Add them to the Worker:**
   ```bash
   npx wrangler secret put VAPID_PRIVATE_KEY     # paste the private key
   npx wrangler secret put VAPID_PUBLIC_KEY      # paste the public key
   ```
   and in `wrangler.toml` → `[vars]` set `VAPID_SUBJECT = "mailto:you@example.com"` (a contact address
   push services can use if something goes wrong).
3. **Turn on the cron trigger:** in `wrangler.toml`, un-comment the `[triggers]` block
   (the first trigger runs every 5 minutes since Dec 28, 2026; alerts are still checked every 15 minutes). The KV namespace from step 3 above is required.
4. `npx wrangler deploy`, then check `/health` shows `"push": true`.
5. **Tell the website the public key:** GitHub → Settings → Secrets and variables → Actions →
   **Variables** → New repository variable `NEXT_PUBLIC_VAPID_PUBLIC_KEY` = the *public* key. Re-run the
   **Deploy to GitHub Pages** workflow.

How it works: when someone turns on "Background alerts (beta)", their browser creates a push
subscription and sends it to `POST /push/subscribe` with their **active** alerts only (id, ticker,
above/below, price). Each 15-minute cron run prices those tickers (same Finnhub → Yahoo path as
`/quote`), sends an encrypted push (RFC 8291 `aes128gcm`, signed with VAPID) for every alert that
crossed, and deletes it (alerts are one-shot, like in the app). Subscriptions that the push service
reports gone (404/410) are deleted; idle records expire after 60 days. iPhone users must add Sentia to
the Home Screen (iOS 16.4+) for any web notification to work.

## Accounts and automatic cloud save (`/auth/*`, `/account/*`)

Used by the website and the apps for all accounts. Needs the `SENTIA_KV` namespace you already have, plus the `RESEND_API_KEY`
secret for email verification and password reset (see "Email verification (Resend)" below). Without that secret, existing
accounts keep working but **new email + password sign-ups are paused** (no unverified bypass).

| Endpoint | What it does |
| --- | --- |
| `POST /auth/signup`, `POST /auth/signin` | Email + password. Passwords are hashed with PBKDF2-SHA256 (100,000 iterations — the Workers maximum — and a random salt per user). Sign-up creates an **unverified** account and emails a code + link; no session until confirmed. Signing in to an unconfirmed account answers `403 { needsVerification }` (and sends a fresh code if the last one expired). |
| `POST /auth/verify`, `POST /auth/verify/resend` | Confirm with `{ email, code }` or `{ token }` (from the link) → session. Codes and links: 30 minutes, single use, stored as salted hashes, 5 wrong codes then a new email is needed. Resend: 1 per 60 s and 5 per 24 h per address; same answer for unknown addresses. |
| `POST /auth/password/forgot`, `/check`, `/reset` | Password reset by email (same code + link, same limits). Always the same answer whether or not the account exists. A reset ends every existing session and confirms the email. |
| `POST /auth/signout`, `GET /auth/me`, `POST /auth/delete` | Sessions are random bearer tokens; only their SHA-256 is stored. "Remember me" = 30 days, otherwise 12 hours. Delete cancels the Stripe subscription first (and stops with 502 `billingPending` if Stripe can't confirm it), then removes the account, its cloud save, its backup copy and its copies in the daily backups. |
| `POST /auth/passkey/*` | Face ID / Touch ID / fingerprint / Windows Hello (WebAuthn passkeys, via `@simplewebauthn/server`). Passkeys are tied to the site's domain: `sentiacoach.com` (works on `www.` too), the `github.io` site, or `localhost`. |
| `GET /auth/providers`, `POST /auth/oauth/nonce`, `POST /auth/oauth/verify` | "Continue with Google / Apple". The ID token's signature is checked against Google's / Apple's published keys (cached for an hour), plus issuer, audience, expiry and a one-time nonce. Off until `GOOGLE_CLIENT_ID` / `APPLE_SERVICES_ID` are set as Worker variables (Cloudflare dashboard or `wrangler secret put`; not in `wrangler.toml`, so deploys never blank them). |
| `GET/POST /account/state`, `GET/POST /account/backup` | Each account's saved progress (max 1 MB). Saves carry a revision number, so one device can't overwrite newer progress from another without the older copy being kept in the backup slot. |

Older accounts (created before email verification existed) count as verified, so nobody is locked out. Unconfirmed sign-ups
are deleted after 7 days (lazily, plus a KV expiry). A verified Google / Apple sign-in for the same address takes over an
unconfirmed email sign-up and drops its password, so nobody can "pre-register" someone else's email.

Protection: per-IP burst limits on sign-in/sign-up, 20 new accounts per IP per day, a 15-minute lockout after 10 wrong passwords for one email, one generic "Email or password is incorrect." message, and per-account limits on saves.

**KV usage:** each automatic save is one KV write (saves are batched a few seconds after the last change). The free Workers plan includes 1,000 KV writes per day for the whole account; with more than a handful of daily users, move to Workers Paid ($5/month, 1 million writes per month).

## Email verification (Resend)

Account emails (verify your email, reset your password) are sent with [Resend](https://resend.com). Free plan (checked
Nov 26, 2026 on resend.com/pricing): **3,000 emails a month, at most 100 a day**, 3 domains, 30-day log retention.

1. Create a free account at <https://resend.com/signup>.
2. **Domains → Add domain** → `sentiacoach.com` (pick the US East region).
3. Resend shows 3 DNS records. In Cloudflare → `sentiacoach.com` → **DNS → Records**, add exactly what Resend shows
   (or press Resend's **Sign in to Cloudflare** button to add them automatically):
   | Type | Name | Value (copy from Resend) | Notes |
   | --- | --- | --- | --- |
   | MX | `send` | `feedback-smtp.us-east-1.amazonses.com` | Priority 10. Only for the `send` subdomain (bounces). |
   | TXT | `send` | `v=spf1 include:amazonses.com ~all` | SPF for the `send` subdomain only. |
   | TXT | `resend._domainkey` | `p=…` (long key) | DKIM. Proxy status: DNS only. |
   **Don't touch the existing root records** that Cloudflare Email Routing created for `support@sentiacoach.com`
   (the `@` MX records `route1/2/3.mx.cloudflare.net` and the `@` TXT `v=spf1 include:_spf.mx.cloudflare.net ~all`).
   Resend's records live on `send.` and `resend._domainkey.`, so both work side by side.
4. Press **Verify DNS records** in Resend (usually minutes, up to 72 hours).
5. **API Keys → Create API key** → permission *Sending access*, domain `sentiacoach.com` → copy it (starts with `re_`).
6. From this `worker` folder: `npx wrangler secret put RESEND_API_KEY` and paste the key, then `npx wrangler deploy`.
7. Check `https://api.sentiacoach.com/health` shows `"emailVerification": true`, then create a test account.

`EMAIL_FROM` in `wrangler.toml` sets the sender (default `Sentia <no-reply@sentiacoach.com>`); replies go to
`support@sentiacoach.com`. `SITE_URL` (default `https://sentiacoach.com`) is where email buttons point when a request
doesn't come from a known website; requests from the github.io site get links back to the github.io site.

## Weekly recap email (`/account/recap`, `/recap/unsubscribe`, `/admin/recap/*`)

Opt-in only (Dec 21, 2026): members turn on **Settings → Weekly recap email** (off by default; needs a
confirmed email). The cron `*/2 13-16 * * SAT,SUN` (every 2 minutes, Saturday + Sunday, 8 AM–noon Eastern) sends each subscriber one
short email from `EMAIL_FROM` via Resend: the week's trades, portfolio value, week % vs SPY, Discipline Score
change (from the daily scores the app saves in `payload.extras.discipline`) and one habit tip from their mood
tags / plans / reviews, plus the not-investment-advice line. Every email has a signed one-click unsubscribe
link and `List-Unsubscribe` / `List-Unsubscribe-Post` headers (RFC 8058). Links are signed with
`RECAP_SECRET` if set, else a key derived from `ADMIN_TOKEN` (rotating either invalidates old links).

Limits (Resend Pro since Dec 23, 2026: 50,000/month shared with every other Sentia email, no daily limit):
at most 35 per cron run (one Resend batch call, so ≤ 1 Resend request every 2 minutes), 4,000 a day (8,000 a
weekend) and 40,000 a month (5 weekends × 8,000, leaving ≥ 10,000 a month for verification, reset, billing and
alert mail). Set in `wrangler.toml` vars `RECAP_PER_RUN` (max 100, Resend's batch limit), `RECAP_PER_DAY` and
`RECAP_PER_MONTH` (each max 50,000); code defaults match. Accounts that don't fit wait for the next run; inactive
(45+ days), unverified and deleted accounts are skipped. KV: toggle = 1 write; each run ≤ 2 writes
(`recap:wk:<Saturday>` progress + `recap:mo:<YYYY-MM>` count); runs with nothing pending write nothing. If the
caps ever bind, whoever has waited longest goes first, so nobody misses out week after week. Up to 10,000
subscribers are read per run; past a few thousand, Workers Free's daily KV list/write limits are the next bound.

Owner tools (Bearer `ADMIN_TOKEN`): `GET /admin/recap/preview?email=…[&format=html]` (dry run, sends nothing),
`POST /admin/recap/test {"email":…}` (one recap to that account's own address, or `"to":"owner"` for the owner inbox; 5/day), `POST /admin/recap/run
{"dry":true}` (what the next batch would send), `GET /admin/recap/status` (this week's progress + run log).

## Help chat (`POST /support/chat`)

The website's floating **Help** button answers from the FAQ on the device first. Questions the FAQ can't match are sent
here; the Worker asks the same AI provider as the coach (`OPENAI_API_KEY`) with a strict prompt that only allows answers
from `src/support-faq.json`, never investment advice, and never claims to change an account. It answers
`{ answered: false }` (the app then offers "Email support@sentiacoach.com") when it can't, when no AI key is set, or when the
limits are reached: 8 questions/min and 40/day per visitor, 1,000/day in total, 400 characters per question.

## Paid plans (Stripe: `/billing/*`)

Free / Base ($4.99) / Elite ($14.99). Step-by-step setup: **BILLING_SETUP.md** in the repo root. Needs four secrets (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_BASE`, `STRIPE_PRICE_ELITE`); until all four are set every `/billing/*` route answers 503 and the site shows "Paid plans launching soon". The plan is written onto the account only by a Stripe webhook whose signature checks out, and `/auth/me` returns it as `account.plan`.

## Shared prices (`/quote`)

Quotes are fetched once and shared by everyone: each Worker instance keeps them in memory, and a
"quote board" in the Cloudflare Cache API (on `api.sentiacoach.com`; a no-op on workers.dev) lets
every instance in a data center reuse them. Fresh for 15 s while the market is open, 1 min pre/after
hours, 10 min when closed. No KV writes. After a Finnhub 429 the Worker backs off for a minute and
uses Yahoo, then the last-known price (labelled delayed); it never invents one. Tickers neither
source can price (delisted, OTC-only) are remembered for 6 h and left out of `/search` suggestions.
The `X-Quote-Cache` response header shows `memory/shared/fetched/stale` counts.

## App error alerts (`/client-error`, `/admin/errors`)

The app reports crashes (uncaught errors, unhandled promise rejections, error-boundary screens) to
`POST /client-error`: scrubbed message + stack, page path, app version, browser family, and at most a
hashed anonymous account id. The Worker emails `christian@sentiacoach.com` (override with the
`ERROR_ALERT_TO` var) through Resend (`RESEND_API_KEY`) at most once per error per hour and at most
25 alerts a day; a message starting with "SENTIA TEST" gets a TEST subject. Counts are kept in memory
and folded into one KV summary (2 KV writes per alert, plus at most one flush per instance per 10 min).

Server-side problems use the same pipeline (path `/worker/<area>`, release `worker`): a Stripe access
event that changed no account (`billing`), a deletion Stripe wouldn't confirm (`deletion`), a daily backup
step that failed or a day still unfinished 12 hours later (`backup`), the free AI coach's site cap being
reached (`coach`). The app also reports a 5xx from the account / billing API.

Read the rolling summary (last 7 days, 40 errors max):

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://api.sentiacoach.com/admin/errors
```

## Reading feedback and stats

```bash
# Feedback (newest first)
curl -H "Authorization: Bearer YOUR_ADMIN_TOKEN" https://sentia-api.<you>.workers.dev/feedback/list

# Usage totals for the last 7 days (days are in UTC)
curl -H "Authorization: Bearer YOUR_ADMIN_TOKEN" "https://sentia-api.<you>.workers.dev/stats?days=7"
```
You can also browse the raw data in the Cloudflare dashboard: **Storage & Databases → KV →
SENTIA_KV** (feedback keys start with `fb:`, daily totals with `ev:`).

## How it protects you
- **Keys never reach the browser.** They are Worker secrets; the website only knows the API URL.
- **CORS** only lets your Pages site (and localhost) call the API from a browser.
- **Push is opt-in and narrow:** only push services' own hosts (Google, Mozilla, Apple, Microsoft) are ever
  contacted for `/push`, and only active alerts are stored.
- **Rate limits:** ticker search 40/min and push sign-ups 20/min per visitor; quotes 60/min per visitor; feedback 3/min and 10/hour per visitor; AI coach 6/min
  plus the daily caps above. Finnhub calls are capped at 50/min with a 1-minute back-off after a 429.
- **Spam guards on feedback:** hidden honeypot field, 2,000-character cap, rate limits.
- **No raw IPs stored.** Rate-limit counters use a one-way hash that changes every day.
- **Prices are never invented.** If neither Finnhub nor Yahoo can price a ticker, the API says so.
  Yahoo prices and stale prices are labelled `delayed`.

## Developing and testing
```bash
npm test            # unit tests (fetch and KV are mocked; no real keys needed)
npm run typecheck
npx wrangler dev    # runs locally at http://127.0.0.1:8787
```
For local secrets during `wrangler dev`, create a `.dev.vars` file (git-ignored) with lines like
`FINNHUB_API_KEY=...`.

## Known limits
- Caching is per Worker instance (workers.dev has no shared edge cache), so very busy periods can
  use more Finnhub calls; the Worker then falls back to Yahoo (labelled Delayed).
- Market state comes from Finnhub's market-status endpoint when a key is set; otherwise from the New
  York clock, which doesn't know market holidays.
- Yahoo's chart API is unofficial and may change or block requests without notice.
- KV counters (rate limits, coach allowances) are approximate under heavy simultaneous use. League
  changes and daily usage totals are exact: they run one at a time in Durable Objects (`LeagueRoom`,
  `DayTally`, SQLite-backed, free plan) and are written through to KV.
- Account saves are exact too (Dec 23, 2026): every cloud save, trade-log append and other-copy backup
  for one account runs in that account's `AccountVault` Durable Object (migration `v2`), so two devices
  can never both be told "saved". The vault keeps its own copy and writes through to KV (reads,
  backups, leagues and the recap read KV). Saves may send only the changed sections (`patch`); a
  mismatch answers 412 `needFull` and the app sends the whole copy. After an admin restore,
  `scripts/restore-backup.mjs` calls `POST /admin/account/resync` (needs `SENTIA_ADMIN_TOKEN`) so the
  vault adopts the restored copy.
- Data limits shared with the app (text lengths, list sizes, ticker rules, the 1 MB save) live in
  `src/limits.ts`; the app imports the same file (`src/lib/validation.ts`).
- Daily backups run in steps of 200 accounts per cron invocation (each under Cloudflare's 1,000
  KV-operation limit), chunks are measured in UTF-8 bytes and kept under 20 MB, 14 days are kept, and a
  deleted account is cut out of every day right away (`bkgone:<uid>` tombstone blocks restores).
- The free plan allows 1,000 KV writes per day (feedback, usage batches and AI-coach counters all
  write). If you outgrow it, Workers Paid ($5/month) raises it to 1 million per month.


## Uptime alerts (Dec 28, 2026)

Every 5 minutes the first cron trigger checks `https://sentiacoach.com/`, `https://sentiacoach.com/app/` and
`https://api.sentiacoach.com/health` from the outside (`compatibility_flags = ["global_fetch_strictly_public"]`
makes same-zone fetches go through the public internet, so the site Worker's route answers). After **2 failed
checks in a row** it emails `christian@sentiacoach.com` and `christian.demarco447267@outlook.com` once
("Sentia DOWN: …") through Resend, then once more when it recovers ("Sentia recovered: …"). No repeats while
it stays down. State: KV `uptime:state`, written only when something changes.

- `GET /admin/uptime` (Bearer ADMIN_TOKEN): the stored state plus a fresh check.
- `POST /admin/uptime/test` (Bearer ADMIN_TOKEN): runs the checks and emails a **SENTIA TEST** copy to both
  addresses (the state isn't touched).
- Second watcher outside Cloudflare: `.github/workflows/uptime.yml` checks `/health` every 5 minutes and opens
  one GitHub issue (label `uptime`) when it's down, closing it on recovery. "Run workflow" with `test` sends a test.

## Daily check-in reminder (Dec 28, 2026)

Optional, off by default, per device, any signed-in plan (Settings → Daily check-in reminder). The app posts its
push subscription to `POST /push/reminder` with a time (`1630`, `1700`, `1800`, `1900`, `2000`, `2100`, ET); `POST
/push/reminder/off` removes it. Stored as KV `remind:<time>:<sha256(endpoint)>` (subscription in the key's metadata,
60-day expiry, refreshed weekly by the app). On market days only (no weekends, no NYSE holidays) the 5-minute cron
sends a slot's reminders 5 and 10 minutes after its time, half each run, at most `REMINDER_PER_PASS` (default 40)
per run to stay under Workers Free's 50 outbound requests per invocation (about 80 devices per time slot). On
Workers Paid set `REMINDER_PER_PASS` higher (e.g. 400) in `[vars]`.
