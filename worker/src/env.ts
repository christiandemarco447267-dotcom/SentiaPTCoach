// Bindings and settings available to the Worker. Everything is optional so the
// Worker degrades feature-by-feature instead of failing as a whole.
export interface Env {
  /** KV namespace for feedback, rate-limit counters and daily usage counts. */
  SENTIA_KV?: KVNamespace;
  /** Durable Objects (wrangler.toml): one lock per friend league, one tally per analytics day. */
  LEAGUE_ROOMS?: DurableObjectBinding;
  DAY_TALLY?: DurableObjectBinding;
  /** One per account: runs that account's cloud saves / trade-log appends one at a time (F05). */
  ACCOUNT_VAULT?: DurableObjectBinding;

  // ---- secrets (npx wrangler secret put NAME) ----
  FINNHUB_API_KEY?: string;
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  /** Long random string; required to read feedback and usage stats. */
  ADMIN_TOKEN?: string;
  /** Optional Discord or Slack incoming-webhook URL that receives each feedback message. */
  FEEDBACK_WEBHOOK_URL?: string;
  /** Optional background price alerts (Web Push). Private key: base64url P-256 "d" (secret). */
  VAPID_PRIVATE_KEY?: string;
  /** Public key (base64url, uncompressed P-256); the same value goes in NEXT_PUBLIC_VAPID_PUBLIC_KEY. */
  VAPID_PUBLIC_KEY?: string;
  /** Resend (https://resend.com) API key for verification + password-reset emails. Missing = no email sign-up. */
  RESEND_API_KEY?: string;
  /** Stripe secret key (sk_live_… / sk_test_…). Missing (or any of the 4 Stripe values) = paid plans "launching soon". */
  STRIPE_SECRET_KEY?: string;
  /** Signing secret of the webhook endpoint (whsec_…), used to verify every Stripe event. */
  STRIPE_WEBHOOK_SECRET?: string;
  /** Stripe price ids (price_…) of the monthly Base ($4.99) and Elite ($14.99) prices. */
  STRIPE_PRICE_BASE?: string;
  STRIPE_PRICE_ELITE?: string;
  /** Optional key for signing weekly-recap unsubscribe links (default: derived from ADMIN_TOKEN). */
  RECAP_SECRET?: string;

  // ---- plain vars (wrangler.toml [vars]) ----
  ALLOWED_ORIGINS?: string;
  COACH_PROVIDER?: string;
  COACH_MODEL?: string;
  COACH_DAILY_LIMIT_PER_IP?: string;
  COACH_DAILY_LIMIT_TOTAL?: string;
  /** AI coach questions per day on the Free plan (per account, and per network for guests). Default 5. */
  COACH_DAILY_LIMIT_FREE?: string;
  /** Fair-use ceiling per account per day on Base / Elite ("unlimited"). Default 200. */
  COACH_DAILY_LIMIT_PAID?: string;
  /** Stronger model for Elite accounts (same provider as COACH_PROVIDER). Empty = the standard model, with longer answers. */
  COACH_MODEL_ELITE?: string;
  SYMBOL_ALLOWLIST?: string;
  /** Contact for push services, e.g. "mailto:you@example.com" (required for background alerts). */
  VAPID_SUBJECT?: string;
  /** "Continue with Google": the OAuth Web client ID (comma-separate several). Empty = Google sign-in off. */
  GOOGLE_CLIENT_ID?: string;
  /** "Continue with Apple" on the web: the Services ID (e.g. com.sentiacoach.web). Empty = Apple sign-in off. */
  APPLE_SERVICES_ID?: string;
  /** Optional: the iOS app's bundle id, accepted as an Apple token audience for a future native sign-in. */
  APPLE_BUNDLE_ID?: string;
  /** Sender for account emails, e.g. "Sentia <no-reply@sentiacoach.com>" (the domain must be verified in Resend). */
  EMAIL_FROM?: string;
  /** Where app error alerts are emailed (default christian@sentiacoach.com). */
  ERROR_ALERT_TO?: string;
  /** Weekly recap batch caps (defaults fit Resend Pro: 35 a run, 4,000 a day, 40,000 a month; see recap.ts). */
  RECAP_PER_RUN?: string;
  RECAP_PER_DAY?: string;
  RECAP_PER_MONTH?: string;
  /** Check-in reminders sent per cron pass (default 40, fits Workers Free's 50 outbound requests). */
  REMINDER_PER_PASS?: string;
  /** Public site address used in email links when the request doesn't come from a known website. */
  SITE_URL?: string;
}

/** The slice of a Durable Object namespace the Worker uses (loose, so tests can pass a fake). */
export type DurableObjectBinding = { idFromName(name: string): unknown; get(id: unknown): { fetch(input: string, init?: RequestInit): Promise<Response> } };

export function intVar(value: string | undefined, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const n = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
