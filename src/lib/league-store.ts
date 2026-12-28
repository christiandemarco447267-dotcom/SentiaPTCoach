// Friend leagues I/O: the Sentia API (Cloudflare Worker, worker/src/leagues.ts), signed in with the
// same Sentia account session (bearer token) as cloud save. Firebase is no longer involved.
//
//   POST /leagues/create  { name, summary }     GET /leagues?codes=A,B
//   POST /leagues/join    { code, summary }     POST /leagues/publish { codes, summary }
//   POST /leagues/leave   { code }
//
// Only the member summary (display name, Discipline Score, 30-day return) is ever sent.
// Framework-free so the parsing can be unit-tested.
import { accountApi, AccountError, currentToken } from "./sentia-accounts";
import type { LeagueMember, MemberSummary } from "./leagues";
import { LIMITS } from "./validation";

export type LeagueInfo = { code: string; name: string };
/** A leaderboard as the API returns it. `youId` is the member id of the signed-in account (if it's a member). */
export type LeagueBoardData = LeagueInfo & { members: LeagueMember[]; youId: string | null };
export type PublishResult = { updated: string[]; unchanged: string[]; throttled: string[]; missing: string[] };

/** The server writes a changed summary at most this often per league (PUBLISH_MIN_INTERVAL_MS in the worker). */
export const LEAGUE_PUBLISH_INTERVAL_MS = 5 * 60 * 1000;
/** How often an open Leagues page re-reads the leaderboards. */
export const LEAGUE_POLL_MS = 60 * 1000;

const CODE = /^[A-HJ-NP-Z2-9]{6}$/;

function token(): string {
  const t = currentToken();
  if (!t) throw new AccountError("You're signed out. Sign in to use leagues.", 401);
  return t;
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && CODE.test(x)) : []);

/** Parse one leaderboard from the API; malformed members are dropped, a malformed league is null. */
export function parseBoard(raw: unknown): LeagueBoardData | null {
  if (!isObj(raw) || typeof raw.code !== "string" || !CODE.test(raw.code) || typeof raw.name !== "string" || !Array.isArray(raw.members)) return null;
  const members: LeagueMember[] = [];
  let youId: string | null = null;
  for (const m of raw.members) {
    if (!isObj(m) || typeof m.id !== "string" || !m.id) continue;
    const name = typeof m.displayName === "string" ? m.displayName.trim().slice(0, LIMITS.leagueDisplayNameMax) : "";
    const score = m.disciplineScore;
    const ret = m.monthlyReturnPct;
    if (!name || typeof score !== "number" || !Number.isInteger(score) || score < 0 || score > 100) continue;
    if (ret !== null && (typeof ret !== "number" || !Number.isFinite(ret))) continue;
    members.push({
      uid: m.id,
      displayName: name,
      disciplineScore: score,
      monthlyReturnPct: ret as number | null,
      updatedAt: typeof m.updatedAt === "number" ? m.updatedAt : undefined,
    });
    if (m.you === true) youId = m.id;
  }
  return { code: raw.code, name: raw.name.slice(0, 40) || raw.code, members, youId };
}

function boardFrom(body: Record<string, unknown>): LeagueBoardData {
  const board = parseBoard(body.league);
  if (!board) throw new AccountError("Sentia sent an unexpected answer. Please try again.", 502);
  return board;
}

export async function createLeague(rawName: string, summary: MemberSummary): Promise<LeagueBoardData> {
  const name = rawName.trim().replace(/\s+/g, " ").slice(0, 40);
  if (!name) throw new AccountError("Give your league a name.", 400);
  return boardFrom(await accountApi("/leagues/create", { token: token(), body: { name, summary } }));
}

export async function joinLeague(code: string, summary: MemberSummary): Promise<LeagueBoardData> {
  return boardFrom(await accountApi("/leagues/join", { token: token(), body: { code, summary } }));
}

/** Leaderboards for the given codes. Codes this account isn't a member of (or that don't exist) come back in `missing`. */
export async function fetchLeagues(codes: readonly string[], signal?: AbortSignal): Promise<{ leagues: LeagueBoardData[]; missing: string[] }> {
  if (!codes.length) return { leagues: [], missing: [] };
  const body = await accountApi(`/leagues?codes=${codes.map(encodeURIComponent).join(",")}`, { token: token(), signal });
  const leagues = (Array.isArray(body.leagues) ? body.leagues : []).map(parseBoard).filter((b): b is LeagueBoardData => b !== null);
  return { leagues, missing: strings(body.missing) };
}

/** Push my summary to every league I'm in. The server only writes it when it changed. */
export async function publishSummary(codes: readonly string[], summary: MemberSummary): Promise<PublishResult> {
  const body = await accountApi("/leagues/publish", { token: token(), body: { codes, summary } });
  return { updated: strings(body.updated), unchanged: strings(body.unchanged), throttled: strings(body.throttled), missing: strings(body.missing) };
}

export async function leaveLeague(code: string): Promise<void> {
  await accountApi("/leagues/leave", { token: token(), body: { code } });
}

/** Stable key for "did my summary change since I last sent it?". */
export function publishKey(codes: readonly string[], summary: MemberSummary): string {
  return `${[...codes].sort().join(",")}|${summary.displayName}|${summary.disciplineScore}|${summary.monthlyReturnPct ?? "-"}`;
}

/**
 * Saved league codes the server says this account is no longer a member of (left on another device,
 * removed, or the league is gone). The app forgets them instead of quietly re-joining, so leaving a
 * league anywhere sticks. Join right after create/join is safe: the server checks the league's
 * live copy before answering "missing".
 */
export function codesToForget(saved: readonly string[], missing: readonly string[]): string[] {
  const gone = new Set(missing.map((c) => c.trim().toUpperCase()));
  return saved.filter((c) => gone.has(c.trim().toUpperCase()));
}

/** The one-line notice shown after the app drops leagues it's no longer in. */
export function forgotLeaguesNotice(codes: readonly string[]): string {
  if (!codes.length) return "";
  const list = codes.join(", ");
  return codes.length === 1
    ? `Removed league ${list} from this device: you're no longer a member (you left it on another device, or it was closed). Join again with its code any time.`
    : `Removed leagues ${list} from this device: you're no longer a member of them. Join again with a code any time.`;
}
