// Server-side problems the owner should hear about (F25): billing events that changed no account,
// a deletion Stripe wouldn't confirm, a daily backup that didn't finish, a backup purge that failed.
// They go through the same pipeline as app crash reports (client-errors.ts): counted in
// GET /admin/errors and emailed at most once per problem per hour, so support has a record.
// Messages are short and never carry emails, tokens or card details (scrubbed again there).
import { processReport, scrub } from "./client-errors";
import type { Env } from "./env";

export type OpsArea = "billing" | "deletion" | "backup" | "leagues" | "coach";

export async function reportServerIssue(env: Env, area: OpsArea, message: string, detail: string, now: number, f: typeof fetch = fetch): Promise<void> {
  const clean = scrub(message).slice(0, 200);
  // Visible in `wrangler tail` / Workers logs even when alerts are off.
  console.error(`[ops:${area}] ${clean} | ${scrub(detail).slice(0, 300)}`);
  try {
    await processReport(
      env,
      { kind: "error", message: `Server ${area}: ${clean}`, stack: `at worker/${area}\n${scrub(detail).slice(0, 300)}`, path: `/worker/${area}`, release: "worker", browser: "worker", account: null, test: false },
      now,
      "https://api.sentiacoach.com",
      f,
    );
  } catch {
    // reporting never breaks the request it's reporting on
  }
}
