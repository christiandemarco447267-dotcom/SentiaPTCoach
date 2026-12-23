# Paid plans (Stripe) — setup for Christian

Sentia has three plans. Everything below is already built; Stripe just needs to be switched on.

| Plan | Price | What it adds |
| --- | --- | --- |
| **Free** | $0 | Core practice app (trades, portfolio, watchlist, markets, theses, allocation, Legends, Discipline Score, insights). AI coach: **5 chats a day**. Trade journal: **latest 10 entries**. Weekly report card: **grade summary**. |
| **Base** | $4.99 / month | Everything in Free + **unlimited AI coach**, **full journal + CSV export**, **full weekly report card + history**, **pre-trade checklist + post-trade review**, **Challenges & badges**. |
| **Elite** | $14.99 / month | Everything in Base + **smarter AI coach** (stronger model, longer answers, higher per-minute allowance), **Time Machine**, **price alerts & push notifications**, **Leagues**, **advanced analytics** (benchmark vs S&P 500 + risk & concentration deep-dive), **Elite badge**. |

The single source of truth for what each plan includes is `src/lib/plans.ts` (app) and `worker/src/plans.ts` (server: plan ids, coach limits).

**Until you finish these steps, nothing is sold:** `/billing/*` answers 503, the Pricing page shows "Paid plans launching soon", the buy buttons are disabled, and no one can unlock a paid plan (there is no bypass).

---

## 1. Create the Stripe account (15 min)

1. Go to <https://dashboard.stripe.com/register> and sign up with your business email.
2. **Activate payments**: Settings → Business → fill in business details, your bank account for payouts, and identity verification. (You can do all of steps 2–5 in **Test mode** first — toggle "Test mode" top right — then repeat in live mode.)
3. Settings → **Customer emails**: turn on "Successful payments" and "Refunds" receipts.
4. Settings → Business → **Public details**: set the support email `support@sentiacoach.com` and website `https://sentiacoach.com`, and links to `https://sentiacoach.com/terms/` and `https://sentiacoach.com/privacy/`.

## 2. Create the two products and prices

Product catalog → **+ Add product**, twice:

| Name | Description | Pricing |
| --- | --- | --- |
| `Sentia Base` | Unlimited AI coach, full journal & report card, checklist & review, challenges. Play money only. | **Recurring**, **$4.99 USD**, **Monthly** |
| `Sentia Elite` | Everything in Base plus smarter coach, Time Machine, alerts, leagues and advanced analytics. Play money only. | **Recurring**, **$14.99 USD**, **Monthly** |

After saving each one, open it and copy the **Price ID** (starts with `price_…`, *not* the product id `prod_…`). You need both in step 5.

(Optional) Settings → Tax → turn on **Stripe Tax** if you need to collect sales tax; ask your accountant.

## 3. Turn on the Customer Portal (where people cancel / change plan / update card)

Settings → Billing → **Customer portal** → *Activate*:
- Allow customers to: **update payment methods**, **view invoice history**, **cancel subscriptions** (choose *cancel at end of billing period*), **switch plans** → add both products (Base and Elite).
- Business information: support email, Terms and Privacy links (same as step 1).
- Save.

## 4. Add the webhook endpoint

Developers → **Webhooks** → **+ Add endpoint**:
- Endpoint URL: `https://api.sentiacoach.com/billing/webhook`
- Events to send (exactly these five):
  - `checkout.session.completed`
  - `customer.subscription.created`
  - `customer.subscription.updated`
  - `customer.subscription.deleted`
  - `invoice.upcoming` (renewal reminder emails, below)
- Save, then on the endpoint page click **Reveal** under *Signing secret* and copy it (starts with `whsec_…`).

### Renewal reminder emails

A few days before a Base or Elite plan renews, Stripe sends `invoice.upcoming` and the Worker
emails the subscriber (through Resend, from `EMAIL_FROM`) with the plan, the amount, the renewal
date and how to manage or cancel it (Settings → Plan & billing → Manage billing). One email per
renewal; none for plans already set to cancel. How many days ahead is set in the Stripe dashboard:
Settings → Billing → Subscriptions → *Upcoming renewal events*. Needs `RESEND_API_KEY`.

## 5. Give the four values to the Worker

Developers → **API keys** → copy the **Secret key** (`sk_live_…`, or `sk_test_…` while testing). Then, in a terminal in the repo:

```bash
cd worker
npx wrangler secret put STRIPE_SECRET_KEY       # paste sk_live_…  (or sk_test_… for testing)
npx wrangler secret put STRIPE_WEBHOOK_SECRET   # paste whsec_…
npx wrangler secret put STRIPE_PRICE_BASE       # paste the Base price id   price_…
npx wrangler secret put STRIPE_PRICE_ELITE      # paste the Elite price id  price_…
```

Optional (in `worker/wrangler.toml` → `[vars]`):
- `COACH_MODEL_ELITE` — a stronger model for Elite on the same provider as `COACH_PROVIDER` (e.g. a larger OpenAI model). Leave empty to use the standard model with longer answers.
- `COACH_DAILY_LIMIT_FREE` (default `5`) and `COACH_DAILY_LIMIT_PAID` (default `200`, the fair-use ceiling for "unlimited").

## 6. Redeploy the Worker and the site

```bash
cd worker
npm install
npm test            # all worker tests should pass
npx wrangler deploy
```

Check it: open <https://api.sentiacoach.com/health> — it should now say `"billing": true`.

Then publish the website as usual (push to `main`; the GitHub Pages workflow builds it). The Pricing page switches from "launching soon" to real buttons automatically once `/health` says `billing: true`.

## 7. Test end to end (in Test mode first)

1. With `sk_test_…` keys and a **test-mode** webhook + test prices, sign in on sentiacoach.com with a confirmed email.
2. Pricing → **Get Base** → Stripe Checkout → card `4242 4242 4242 4242`, any future date, any CVC, any ZIP.
3. You land on Settings → Plan & billing, which should show **Base** within a few seconds. Challenges, CSV export and the full report card unlock.
4. Settings → **Manage billing** → switch to Elite → back in Sentia, Time Machine / Leagues / alerts unlock and the Elite badge appears.
5. Manage billing → **Cancel** → the plan shows "Cancelled. You keep Elite until …"; after the period ends (or cancel immediately in the Stripe dashboard) the account returns to Free.
6. Stripe → Developers → Webhooks → your endpoint → every event should show **200**.
7. Swap all four secrets to the **live** values (live webhook has its own `whsec_…`), redeploy, and do one real purchase + refund yourself.

## Notes

- **Who can buy:** only signed-in accounts with a confirmed email. Guests see the plans and a "Sign in to choose" button.
- **Already paying?** "Get Elite" for a Base member opens the Customer Portal (Stripe prorates the change) instead of starting a second subscription.
- **Deleting an account** first cancels every billable Stripe subscription on its customer and waits for Stripe to confirm each one is `canceled`. If Stripe refuses or can't be reached, nothing is deleted: the person sees "We couldn't confirm ... nothing was deleted yet", and you get an alert (GET /admin/errors, path `/worker/deletion`).
- **Payment vs access:** an access event (checkout / subscription) that matches no account or price is kept for 30 days under `billing:unmatched:<eventId>` and raised as an alert (`/worker/billing`). `POST /billing/sync` (signed in) re-reads the account's subscriptions from Stripe and applies the newest; the app calls it after Checkout, after Manage billing, and when a paid plan's renewal date has passed without an update.
- **Friend discount:** if Stripe refuses the $5 coupon (or can't confirm the friend is eligible), no checkout opens; the app offers "Try the discount again" or "Continue at the regular price" (`skipDiscount: true`).
- **Refunds** are done in the Stripe dashboard (Payments → the payment → Refund). The Terms say no refunds for partial months unless the law requires it.
- **Phone apps:** Apple and Google require their own in-app purchase for digital subscriptions, so the App Store / Google Play builds show no buy buttons (see STORE_RELEASE.md → 9c). A plan bought on the website works in the app after signing in.
- **Legal:** Terms §9 "Subscriptions and payments" and the Privacy Policy's Stripe paragraph were drafted for you. **Have a lawyer review them before you start charging**, including auto-renewal disclosure rules (e.g. California's automatic renewal law), refunds, consumer rights outside the US, and sales tax.
- **Stray file:** delete the stray `https:` folder at the repo root by hand if it's still there (it isn't part of the app).
- **Managed Payments (Stripe as reseller, "Sold through Link" on checkout):** new Stripe accounts have it on by default. It needs (a) a product tax code on each product (Base and Elite use `txcd_10103000`, SaaS personal use, set in test mode on Dec 1, 2026) and (b) Stripe API version `2025-03-31.basil` or newer, which the Worker now sends. If you'd rather be the merchant of record yourself (you handle sales tax), turn Managed Payments off in Stripe → Settings → Managed Payments; checkout works either way. Decide before going live, and make the live products match.
- **Checkout says "Couldn't start checkout right now":** run `npx wrangler tail` in `worker/` and try again; the Worker logs Stripe's own error message (never the key).
- **Customer Portal:** plan switching lists Base and Elite with quantity changes turned off (set Dec 1, 2026 in test mode). Repeat this for the live-mode portal.

## Invite-a-friend referrals (Dec 21, 2026)

Friends who open `https://sentiacoach.com/invite/?c=CODE` get $5 off their first Elite month; the person who invited them gets $5 off their next bill once that first payment goes through (code: `worker/src/referrals.ts`, terms: /subscriptions#referrals).

Mechanism: two Stripe **coupons** (works with Managed Payments; tested in test mode Dec 21, 2026). Customer-balance credits are not used.

Live setup (one time, in the Stripe dashboard or API, live mode):
1. Coupon id `SENTIA_REF_FRIEND_5`: $5.00 USD off, duration **once**, name "Referral: $5 off your first Elite month", applies to the **Elite** product only.
2. Coupon id `SENTIA_REF_REWARD_5`: $5.00 USD off, duration **once**, name "Referral reward: $5 off your next bill" (all products).
3. Webhook endpoint `https://api.sentiacoach.com/billing/webhook`: also send `invoice.paid`, `charge.refunded`, `charge.dispute.created`.

Until both coupons exist the app shows "Invites are coming soon" and Checkout never adds a discount. Rules enforced by the Worker: new subscribers only (no Stripe customer on the account, no subscription under the email), no self-referral (same account / email incl. +tags and Gmail dots / Stripe customer / card fingerprint), one reward per friend, at most 12 rewards per referrer in 365 days, one reward coupon per bill (extra rewards wait), and a refund or dispute of the friend's payment within 14 days removes an unused reward.
