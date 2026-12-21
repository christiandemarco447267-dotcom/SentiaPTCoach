// Invite a friend: $5 off their first Elite month, $5 off your next bill (worker/src/referrals.ts).
// The app only shows and shares the code; the server decides who gets a discount or a reward.
import { accountApi, currentToken } from "./sentia-accounts";

export const PENDING_REF_KEY = "sentia.ref.v1";
/** A saved invite code is kept this long on the device (then the friend has to open the link again). */
export const PENDING_REF_MAX_AGE_MS = 60 * 86_400_000;
const CODE_RE = /^[2-9A-HJKMNP-Z]{7}$/;

export type ReferralSummary = {
  code: string;
  url: string;
  /** false until both Stripe coupons exist: show "coming soon", don't promise a discount. */
  active: boolean;
  friendDiscountCents: number;
  rewardCents: number;
  invited: number;
  earned: number;
  waiting: number;
  onNextBill: number;
  used: number;
  reversed: number;
  cap: number;
  remainingThisYear: number;
  referredBy: { code: string; discountAvailable: boolean } | null;
};

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function deviceStore(): Store | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function cleanReferralCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return CODE_RE.test(code) ? code : null;
}

/** Remember an invite code from a link until the friend signs in and checks out. */
export function savePendingReferral(raw: unknown, store: Store | null = deviceStore(), now = Date.now()): string | null {
  const code = cleanReferralCode(raw);
  if (!code || !store) return code;
  try {
    store.setItem(PENDING_REF_KEY, JSON.stringify({ code, at: now }));
  } catch {
    // Storage full or blocked: the code still works if typed in later.
  }
  return code;
}

export function pendingReferral(store: Store | null = deviceStore(), now = Date.now()): string | null {
  if (!store) return null;
  try {
    const raw = store.getItem(PENDING_REF_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { code?: unknown; at?: unknown };
    const code = cleanReferralCode(v.code);
    if (!code || typeof v.at !== "number" || now - v.at > PENDING_REF_MAX_AGE_MS) {
      store.removeItem(PENDING_REF_KEY);
      return null;
    }
    return code;
  } catch {
    return null;
  }
}

export function clearPendingReferral(store: Store | null = deviceStore()): void {
  try {
    store?.removeItem(PENDING_REF_KEY);
  } catch {
    // ignore
  }
}

export async function fetchReferral(): Promise<ReferralSummary | null> {
  const token = currentToken();
  if (!token) return null;
  try {
    return await accountApi<ReferralSummary>("/referrals/me", { token });
  } catch {
    return null;
  }
}

export type ClaimOutcome = { ok: true } | { ok: false; message: string; reason?: string };

/** Attach the saved invite code to the signed-in account (safe to call more than once). */
export async function claimPendingReferral(): Promise<ClaimOutcome | null> {
  const code = pendingReferral();
  const token = currentToken();
  if (!code || !token) return null;
  try {
    await accountApi("/referrals/claim", { method: "POST", token, body: { code } });
    clearPendingReferral();
    return { ok: true };
  } catch (error) {
    const e = error as { message?: string; status?: number; body?: { reason?: string } };
    // A final answer (own code, already used one, not a new subscriber): forget the code. Network errors keep it.
    if (e.status && e.status >= 400 && e.status < 500 && e.status !== 429) clearPendingReferral();
    return { ok: false, message: e.message ?? "Couldn't use that invite.", reason: e.body?.reason };
  }
}

export function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

export function shareText(summary: Pick<ReferralSummary, "friendDiscountCents">): string {
  return `I practice investing with play money on Sentia. Use my invite for ${dollars(summary.friendDiscountCents)} off your first month of Elite:`;
}
