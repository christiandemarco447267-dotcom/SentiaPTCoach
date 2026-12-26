# Friend leagues

Friend leagues let people compare **Discipline Scores** (30-day return breaks ties) by sharing a
six-character code or an invite link. Since Dec 20, 2026 they run on the **Sentia API** (the
Cloudflare Worker `sentia-api` at `https://api.sentiacoach.com`) and use the same Sentia account
sign-in as everything else (email + password, Face ID / Touch ID passkeys, Google / Apple).
Firebase is no longer involved, and there is nothing extra to set up: leagues are on whenever the
Worker has its KV namespace (`/health` → `"leagues": true`).

Who can use them:

| Visitor | What they see on /app/leagues |
| --- | --- |
| Signed out | "Friend leagues need a Sentia account" with Sign in / Create an account (an invite link keeps its code through sign-in). |
| Signed in, Free or Base | Join with a code or invite link, see and leave the leagues they're in. "Create a league" shows an Elite lock with an upgrade button. |
| Signed in, Elite | Create a league, join with a code, leaderboards. |

Since Dec 21, 2026 **creating** a league needs Elite, but **joining** one is free on every plan, so an Elite
member can invite friends who don't pay. The 50-member cap and the abuse limits below still apply.

Only a tiny summary is shared with league members: display name, Discipline Score and 30-day return.
Holdings, trades and balances never leave the user's own account. Members are shown to each other by
a per-league id, never by account id or email.

## API (worker/src/leagues.ts)

All routes need a signed-in session (`Authorization: Bearer <token>`).

| Route | Body | Notes |
| --- | --- | --- |
| `POST /leagues/create` | `{ name, summary }` | Elite only. Name 1–40 chars. Max 10 creates per account per day. |
| `POST /leagues/join` | `{ code, summary }` | Any signed-in account (Free, Base, Elite). Max 50 members per league; max 20 *new* joins per account per day (re-joins don't count). |
| `GET /leagues?codes=A,B` | | Leaderboards for up to 10 leagues. Leagues you're not in come back in `missing` (no peeking). |
| `POST /leagues/publish` | `{ codes, summary }` | Updates your row only when it changed (at most every 5 minutes per league) plus a once-a-day refresh. |
| `POST /leagues/leave` | `{ code }` | Always allowed (also after a plan ends). |

`summary` = `{ displayName (1–30), disciplineScore (0–100 integer), monthlyReturnPct (−100…1000 or null) }`.
Deleting an account (`POST /auth/delete`) also removes it from every league saved in its cloud copy.

## Storage and the free Workers plan

One KV key per league: `lg:<CODE>` holds the league name and every member's summary, so a leaderboard
is one KV read and a member update is one KV write. The app ranks the leaderboard itself.

Workers FREE plan KV limits are 1,000 writes/day and 100,000 reads/day (shared with cloud save and the
rest of the API). Leagues stay small inside that:

- a write happens only on create / join / leave, or when a member's summary actually changed
  (throttled to once per 5 minutes per league), plus one refresh per member per league per day;
- the Leagues page re-reads leaderboards once a minute only while it is open and visible
  (one read per league plus the session check).

Rough cost: about 2–4 writes per active member per league per day. KV is eventually consistent, so two
members updating the same league in the same second can drop one update; the app re-sends on its next
change and quietly re-joins if its row went missing.

## Fair play: edits and realistic mode (Dec 25, 2026)

- Filled trades can't be edited while the account is in any league (standings use the account's own returns).
- Realistic mode (commission + market-order slippage, Settings) is **paused while in a league**: no costs are
  applied to league trades, and the switch can't be changed until every league is left. League scoring therefore
  never includes realistic-mode costs. See `src/lib/realistic.ts`.

## Old Firebase leagues

The site never had Firebase configured in production (no `NEXT_PUBLIC_FIREBASE_*` variables), so no
league data existed there and nothing needed migrating. The Firebase sign-in path in the code (used
only when a build sets those variables) no longer includes leagues; the `leagues/...` section of
`firestore.rules` is unused.
