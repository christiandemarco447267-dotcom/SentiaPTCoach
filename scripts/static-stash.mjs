// Shared by build-static.mjs and build-pages.mjs: move the server-only files (API routes, proxy) aside
// for a static export and always put them back. A lock file stops a second export in the same folder
// from "recovering" (moving back) files that a running export has parked (assessment F34).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export const DEFAULT_MOVES = [
  ["src/app/api", "api"],
  ["src/proxy.ts", "proxy.ts"],
];

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM"; // exists, owned by someone else
  }
}

/**
 * @param {string} root project folder
 * @param {[string, string][]} moves [path in the project, name inside the stash]
 */
export function createStash(root, moves = DEFAULT_MOVES, pid = process.pid) {
  const stash = path.join(root, ".static-build-stash");
  const lock = `${stash}.lock`;

  function readLock() {
    try {
      return JSON.parse(readFileSync(lock, "utf8"));
    } catch {
      return null;
    }
  }

  /** Put parked files back (only files whose original place is empty) and clear the stash. */
  function restore() {
    for (const [from, name] of moves) {
      const parked = path.join(stash, name);
      if (existsSync(parked) && !existsSync(path.join(root, from))) renameSync(parked, path.join(root, from));
    }
    rmSync(stash, { recursive: true, force: true });
  }

  return {
    stash,
    lock,
    /** Take the lock, recover from an interrupted run, and park the files. Throws if another export is running. */
    acquire() {
      const held = readLock();
      if (held && held.pid !== pid && alive(held.pid)) {
        throw new Error(
          `Another static export (process ${held.pid}, started ${held.startedAt}) is using this folder. ` +
            `Wait for it to finish, or delete ${path.basename(lock)} if that process is gone.`,
        );
      }
      restore(); // a previous run was interrupted (its process is gone): put its files back first
      writeFileSync(lock, JSON.stringify({ pid, startedAt: new Date().toISOString() }));
      mkdirSync(stash, { recursive: true });
      for (const [from, name] of moves) if (existsSync(path.join(root, from))) renameSync(path.join(root, from), path.join(stash, name));
    },
    /** Put everything back and drop the lock (only this run's lock). */
    release() {
      restore();
      if (readLock()?.pid === pid) rmSync(lock, { force: true });
    },
  };
}

/** Park the files, run `build`, always restore (also on Ctrl-C). Returns build's exit status. */
export function withStash(root, build, moves = DEFAULT_MOVES) {
  const s = createStash(root, moves);
  s.acquire();
  const onSignal = () => {
    s.release();
    process.exit(130);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    return build();
  } finally {
    s.release();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}
