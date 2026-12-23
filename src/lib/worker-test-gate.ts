// When may the app tests that run the real Worker code in-process be skipped?
// Only on a developer machine without worker/ dependencies. In CI (or with
// SENTIA_REQUIRE_WORKER_TESTS=1) they always run, so a missing install fails the
// build instead of passing with "skipped" (assessment F58, Dec 23, 2026).
export type WorkerTestGate = { skip?: string };

export function workerTestGate(depsInstalled: boolean, env: Record<string, string | undefined> = process.env): WorkerTestGate {
  if (depsInstalled) return {};
  const required = Boolean(env.CI) || env.SENTIA_REQUIRE_WORKER_TESTS === "1";
  if (required) {
    throw new Error("worker/ dependencies are not installed, so the recovery tests can't run. Run `npm ci --prefix worker` first (CI must install them).");
  }
  return { skip: "worker/ dependencies not installed (cd worker && npm ci)" };
}
