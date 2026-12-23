// Deleting an account, in one place (POST /auth/delete in accounts.ts calls this).
//
// Order matters (F44, F49):
//  1. Billing first. Every Stripe subscription on the account is canceled and Stripe must confirm it.
//     If Stripe refuses or can't be reached, NOTHING is deleted and the app is told so (billingPending),
//     so nobody loses their account while a charge can still happen.
//  2. Then the account's AccountVault (Durable Object copy of the cloud save and trade log) is emptied
//     and marked deleted, so no save can bring the data back. If that can't be confirmed, nothing else
//     is deleted yet and the app is asked to try again (billing is already stopped by then).
//  3. Then the data: referral records, league rows, the cloud copy + other-copy slot + trade log,
//     the weekly-recap opt-in.
//  4. Then the daily backups: the account is cut out of every day's backup it's in, and a tombstone
//     (bkgone:<uid>) blocks any restore of it right away. A backup day that couldn't be rewritten now
//     is retried by the backup cron; backups are kept 14 days at most either way.
//  5. Last, the sign-in records (user, email pointer, passkeys, providers, session).
import type { UserRecord } from "./auth";
import { deleteUserRecords } from "./auth";
import { deleteAccountState } from "./account-state";
import { wipeVault } from "./account-vault";
import { purgeAccountFromBackups } from "./backups";
import { forgetBillingForDeletedAccount, stopBillingForDeletion } from "./billing";
import type { Env } from "./env";
import { leaveAllLeagues, savedLeagueCodes } from "./leagues";
import { reportServerIssue } from "./ops";
import { dropRecapSubscription } from "./recap";
import { deleteReferralData } from "./referrals";

export const BILLING_NOT_STOPPED =
  "We couldn't confirm with our payment provider that your subscription is cancelled, so nothing was deleted yet. Your account and plan are unchanged. Please try again in a few minutes, or cancel in Settings > Plan & billing > Manage billing first. Need help? support@sentiacoach.com";

export type DeletionResult =
  | { ok: true; canceledSubscriptions: number; backupsPurged: boolean }
  | { ok: false; billingPending: true; error: string }
  | { ok: false; retry: true; error: string };

export const DELETION_RETRY =
  "We couldn't finish deleting your account just now. Your subscription is cancelled; nothing else was deleted yet. Please try again in a minute. Need help? support@sentiacoach.com";

export async function deleteAccountEverywhere(env: Env, kv: KVNamespace, user: UserRecord, token: string | null, now: number, f: typeof fetch = fetch): Promise<DeletionResult> {
  const billing = await stopBillingForDeletion(env, user, f);
  if (!billing.ok) {
    await reportServerIssue(env, "deletion", `Account deletion stopped: billing not confirmed (${billing.reason})`, billing.detail ?? "", now, f);
    return { ok: false, billingPending: true, error: BILLING_NOT_STOPPED };
  }
  const wiped = (await wipeVault(env, user.id, now).catch(() => false)) || (await wipeVault(env, user.id, now).catch(() => false));
  if (!wiped) {
    await reportServerIssue(env, "deletion", "Account deletion stopped: account vault not wiped", "", now, f);
    return { ok: false, retry: true, error: DELETION_RETRY };
  }
  await forgetBillingForDeletedAccount(kv, user);
  await deleteReferralData(kv, user.id).catch(() => undefined);
  // Remove this account's row from every friend league it was in (codes come from its cloud copy).
  await leaveAllLeagues(env, kv, user.id, await savedLeagueCodes(kv, user.id).catch(() => [])).catch(() => undefined);
  await deleteAccountState(kv, user.id);
  await dropRecapSubscription(kv, user.id).catch(() => undefined);
  const purge = await purgeAccountFromBackups(kv, user.id, now).catch(() => ({ purged: [] as string[], pending: ["?"] }));
  if (purge.pending.length) await reportServerIssue(env, "backup", "Deleted account still in some backup days (cron will retry)", `${purge.pending.length} day(s)`, now, f);
  await deleteUserRecords(kv, user, token);
  return { ok: true, canceledSubscriptions: billing.canceled.length, backupsPurged: purge.pending.length === 0 };
}
