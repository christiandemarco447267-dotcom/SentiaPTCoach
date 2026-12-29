"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, Lock, LogOut, Medal, Share2, Users } from "lucide-react";
import { assetPath } from "@/lib/asset";
import { friendlyAuthError } from "@/lib/auth-helpers";
import { useAuth } from "@/lib/auth";
import { trailingReturnPct } from "@/lib/benchmark";
import { formatPercent } from "@/lib/format";
import {
  createLeague,
  fetchLeagues,
  joinLeague,
  LEAGUE_POLL_MS,
  LEAGUE_PUBLISH_INTERVAL_MS,
  leaveLeague,
  publishKey,
  publishSummary,
  codesToForget,
  forgotLeaguesNotice,
  type LeagueBoardData,
} from "@/lib/league-store";
import { buildMemberSummary, normalizeLeagueCode, rankLeague, type LeagueSort, type MemberSummary } from "@/lib/leagues";
import { useApp } from "@/lib/store";
import { LIMITS } from "@/lib/validation";
import { usePlan } from "@/lib/use-plan";
import { LockTag, UpgradeButton } from "./plan-gate";
import { useDiscipline } from "./discipline-card";
import { EmptyState, Loading, Panel, PageHeader } from "./ui";
import { track } from "@/lib/analytics";

/** "5 min ago" for leaderboard freshness. */
export function updatedAgo(ms: number | undefined, now: number): string {
  if (!ms) return "";
  const mins = Math.max(0, Math.round((now - ms) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

/** Link that opens Leagues with the join code filled in. */
function inviteLink(code: string): string {
  if (typeof window === "undefined") return "";
  return `${window.location.origin}${assetPath("/app/leagues/")}?join=${code}`;
}

function LockedState({ configured, joinCode }: { configured: boolean; joinCode: string | null }) {
  return (
    <Panel strong className="stack gap-md locked-panel">
      <span className="lock-icon">
        <Lock size={24} />
      </span>
      <strong style={{ fontSize: "1.15rem" }}>Friend leagues need a Sentia account</strong>
      <span className="muted">
        Leagues let friends compare <strong>Discipline Scores</strong> (and monthly return as a tiebreaker) by sharing a
        six-letter code. Only a tiny summary is shared: your display name, score and 30-day return — never your holdings,
        trades or balances.
      </span>
      {configured ? (
        <div className="stack gap-sm">
          {joinCode ? (
            <span className="pill pill-primary" style={{ width: "fit-content" }}>
              You were invited to league {joinCode}. Sign in to join.
            </span>
          ) : null}
          <div className="row wrap gap-sm">
            <Link href="/signup" className="btn btn-primary">
              Create an account
            </Link>
            <Link href={`/signin?next=${encodeURIComponent(joinCode ? `/app/leagues?join=${joinCode}` : "/app/leagues")}`} className="btn">
              Sign in
            </Link>
          </div>
          <span className="small dim">
            Joining a friend&apos;s league is free on every plan; creating your own is part of Elite. Accounts need a verified email, and your paper portfolio comes with you when you sign up.
          </span>
        </div>
      ) : (
        <span className="small dim">
          Leagues need a Sentia account, and accounts aren&apos;t available on this version yet. Everything else works
          without one, and your practice portfolio stays on this device.
        </span>
      )}
    </Panel>
  );
}

export function LeaguesView() {
  const { provider, account, signedIn, loading } = useAuth();
  // Leagues run on the Sentia API with the same Sentia account.
  const configured = provider === "sentia";
  const plan = usePlan();
  const { ready, state } = useApp();
  const params = useSearchParams();
  const joinCode = normalizeLeagueCode(params.get("join") ?? "");
  if (!ready || !state || loading || plan.loading) return <Loading />;
  // Any signed-in account can join a league by invite and see its leaderboard (Dec 21, 2026);
  // creating a league stays an Elite feature (plan.can("leagues")).
  return (
    <div className="stack gap-lg animate-in">
      <PageHeader title="Friend leagues" subtitle="Compete on process, not just profit. Ranked by Discipline Score." />
      {configured && signedIn && account ? <Leagues joinCode={joinCode} canCreate={plan.can("leagues")} /> : <LockedState configured={configured} joinCode={joinCode} />}
      <p className="disclaimer">Paper-trading results only. Leaderboards are for fun and learning, not investment advice.</p>
    </div>
  );
}

function Leagues({ joinCode, canCreate }: { joinCode: string | null; canCreate: boolean }) {
  const { state, actions } = useApp();
  const discipline = useDiscipline();
  const [name, setName] = useState("");
  const [code, setCode] = useState(joinCode && !(state?.leagues ?? []).includes(joinCode) ? joinCode : "");
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [boards, setBoards] = useState<Record<string, LeagueBoardData>>({});
  const [missing, setMissing] = useState<string[]>([]);
  const [loadError, setLoadError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const lastPublished = useRef("");
  const [retryTick, setRetryTick] = useState(0);

  const summary: MemberSummary | null = useMemo(() => {
    if (!state || !discipline) return null;
    // eslint-disable-next-line react-hooks/purity -- the 30-day window is relative to now
    const ret = trailingReturnPct(state.snapshots, Date.now(), 30);
    return buildMemberSummary({ displayName: state.profileName || "Investor", disciplineScore: discipline.score, monthlyReturnPct: ret });
  }, [state, discipline]);

  const codes = useMemo(() => state?.leagues ?? [], [state?.leagues]);
  const codesKey = codes.join(",");

  const putBoard = useCallback((board: LeagueBoardData) => {
    setBoards((prev) => ({ ...prev, [board.code]: board }));
    setMissing((prev) => prev.filter((c) => c !== board.code));
  }, []);

  // A league I still have saved but the server says I'm not in (I left on another device, or it was
  // closed): forget it on this device too. Never re-join on my own — leaving has to stick.
  const forgetGone = useCallback(
    (saved: readonly string[], gone: readonly string[]) => {
      const drop = codesToForget(saved, gone);
      if (!drop.length) return;
      for (const c of drop) actions.forgetLeague(c);
      setBoards((prev) => {
        const next = { ...prev };
        for (const c of drop) delete next[c];
        return next;
      });
      setMissing((prev) => prev.filter((c) => !drop.includes(c)));
      setMessage({ tone: "ok", text: forgotLeaguesNotice(drop) });
    },
    [actions],
  );

  // Read every leaderboard I'm in: now, every minute while the page is visible, and when it comes back into view.
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      if (!codesKey) return;
      try {
        const res = await fetchLeagues(codesKey.split(","), signal);
        setBoards(Object.fromEntries(res.leagues.map((b) => [b.code, b])));
        setMissing(res.missing);
        forgetGone(codesKey.split(","), res.missing);
        setLoadError("");
      } catch (err) {
        if (signal?.aborted) return;
        setLoadError(friendlyAuthError(err, "Couldn't load your leagues. Check your connection; they'll retry in a minute."));
      } finally {
        if (!signal?.aborted) setLoaded(true);
      }
    },
    [codesKey, forgetGone],
  );

  useEffect(() => {
    if (!codesKey) return;
    const ctrl = new AbortController();
    const first = window.setTimeout(() => void refresh(ctrl.signal), 0);
    const tick = () => {
      if (document.visibilityState === "visible") void refresh(ctrl.signal);
    };
    const timer = window.setInterval(tick, LEAGUE_POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      ctrl.abort();
      window.clearTimeout(first);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [codesKey, refresh]);

  // Keep my public summary fresh in every league I'm in. The server only writes real changes
  // (and at most every few minutes), so a throttled change is retried after that wait.
  useEffect(() => {
    if (!summary || !codesKey) return;
    const key = publishKey(codesKey.split(","), summary);
    if (key === lastPublished.current) return;
    let timer = 0;
    let alive = true;
    void publishSummary(codesKey.split(","), summary)
      .then((res) => {
        if (!alive) return;
        if (res.throttled.length) {
          timer = window.setTimeout(() => setRetryTick((n) => n + 1), LEAGUE_PUBLISH_INTERVAL_MS + 5_000);
        } else {
          lastPublished.current = key;
        }
        if (res.missing.length) forgetGone(codesKey.split(","), res.missing);
        if (res.updated.length) void refresh();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [summary, codesKey, retryTick, refresh, forgetGone]);


  if (!summary) return <Loading />;

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ tone: "ok", text: await fn() });
    } catch (err) {
      setMessage({ tone: "error", text: friendlyAuthError(err, err instanceof Error ? err.message : "Something went wrong.") });
    } finally {
      setBusy(false);
    }
  };

  const atLimit = codes.length >= LIMITS.maxLeagues;

  const create = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    void run(async () => {
      if (atLimit) throw new Error(`You can be in up to ${LIMITS.maxLeagues} leagues. Leave one first.`);
      const league = await createLeague(name, summary);
      putBoard(league);
      actions.rememberLeague(league.code);
      track("league_created");
      setName("");
      return `League created. Share the code ${league.code} with friends.`;
    });
  };

  const join = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeLeagueCode(code);
    if (!normalized) return setMessage({ tone: "error", text: "League codes are 6 letters/numbers, e.g. K7Q2MX." });
    void run(async () => {
      if (codes.includes(normalized)) return "You're already in that league.";
      if (atLimit) throw new Error(`You can be in up to ${LIMITS.maxLeagues} leagues. Leave one first.`);
      const league = await joinLeague(normalized, summary);
      putBoard(league);
      actions.rememberLeague(league.code);
      track("league_joined");
      setCode("");
      return `Joined “${league.name}”.`;
    });
  };

  const createForm = (
    <form className="stack gap-sm" onSubmit={create}>
      <label htmlFor="league-name">
        <strong>Create a league</strong>
      </label>
      <div className="row gap-sm">
        <input id="league-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={LIMITS.leagueNameMax} placeholder="Weekend Warriors" />
        <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>
          Create
        </button>
      </div>
    </form>
  );
  const joinForm = (
    <form className="stack gap-sm" onSubmit={join}>
      <label htmlFor="league-code">
        <strong>Join with a code</strong>
      </label>
      <div className="row gap-sm">
        <input id="league-code" className="input" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={8} placeholder="K7Q2MX" autoComplete="off" />
        <button type="submit" className={canCreate ? "btn" : "btn btn-primary"} disabled={busy || !code.trim()}>
          Join
        </button>
      </div>
    </form>
  );

  return (
    <>
      <Panel className="stack gap-md">
        <div className="grid grid-2">
          {canCreate ? createForm : null}
          {joinForm}
          {canCreate ? null : (
            <div className="stack gap-sm" data-locked="leagues">
              <span className="row gap-sm wrap">
                <strong>Create a league</strong> <LockTag feature="leagues" />
              </span>
              <span className="small muted">
                Starting your own league is part of Elite. Joining one with a friend&apos;s invite code or link is free on every plan.
              </span>
              <span>
                <UpgradeButton feature="leagues" small />
              </span>
            </div>
          )}
        </div>
        {message ? (
          <span className={message.tone === "ok" ? "form-ok" : "form-error"} role="status">
            {message.text}
          </span>
        ) : null}
        <span className="small dim">
          You share: “{summary.displayName}”, Discipline Score {summary.disciplineScore}, 30-day return{" "}
          {summary.monthlyReturnPct === null ? "— (not enough history yet)" : formatPercent(summary.monthlyReturnPct, true)}. Change your
          display name in Settings.
        </span>
      </Panel>

      {loadError ? <span className="form-error">{loadError}</span> : null}
      {codes.length === 0 ? (
        <EmptyState
          title="You're not in a league yet"
          hint={canCreate ? "Create one and share the code, or join a friend's." : "Got an invite? Enter the code above. Joining is free; a friend on Elite can start one and send you the link."}
        />
      ) : (
        codes.map((c) => (
          <LeagueBoard
            key={c}
            code={c}
            board={boards[c] ?? null}
            missing={missing.includes(c)}
            loading={!loaded}
            onLeave={() => {
              actions.forgetLeague(c);
              setBoards((prev) => {
                const next = { ...prev };
                delete next[c];
                return next;
              });
            }}
          />
        ))
      )}
      {codes.length ? (
        <span className="small dim">
          Scores refresh every minute while you have Sentia open. Ranking: Discipline Score first, then 30-day return (Sort: Return flips that on your screen only).
        </span>
      ) : null}
    </>
  );
}

const SORT_KEY = "sentia.leagueSort.v1";

/** Dec 29, 2026: "Sort: Discipline | Return" on the leaderboard (this device only; the league's ranking is unchanged). */
function useLeagueSort(): [LeagueSort, (v: LeagueSort) => void] {
  // Boards only render signed in, after load (never pre-rendered), so reading storage here is safe.
  const [sort, setSort] = useState<LeagueSort>(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(SORT_KEY) === "return" ? "return" : "discipline";
    } catch {
      return "discipline";
    }
  });
  const set = useCallback((v: LeagueSort) => {
    setSort(v);
    try {
      window.localStorage.setItem(SORT_KEY, v);
    } catch {
      // storage blocked: this visit only
    }
  }, []);
  return [sort, set];
}

function LeagueBoard({ code, board, missing, loading, onLeave }: { code: string; board: LeagueBoardData | null; missing: boolean; loading: boolean; onLeave: () => void }) {
  const [sort, setSort] = useLeagueSort();
  const [copied, setCopied] = useState<"" | "code" | "link">("");
  const [leaving, setLeaving] = useState(false);
  // eslint-disable-next-line react-hooks/purity -- "updated x min ago" is relative to now
  const now = Date.now();
  const leagueName = board?.name ?? code;
  const members = board?.members ?? null;

  const share = async () => {
    const url = inviteLink(code);
    const text = `Join my Sentia paper-trading league “${leagueName}” with code ${code}.`;
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: "Sentia league invite", text, url });
        track("share_used");
        return;
      }
      await navigator.clipboard.writeText(`${text} ${url}`);
      setCopied("link");
      track("share_used");
    } catch {
      // Share sheet dismissed or clipboard blocked: the code stays visible.
    }
  };

  const ranked = members ? rankLeague(members, sort) : [];

  return (
    <Panel strong className="stack gap-md">
      <div className="row between wrap gap-sm">
        <strong className="row gap-sm">
          <Users size={18} /> {leagueName}
        </strong>
        <div className="row gap-sm">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              // Clipboard can be denied (permissions / insecure context); the code stays visible on the button.
              void navigator.clipboard?.writeText(code).then(() => setCopied("code"), () => undefined);
            }}
            title="Copy invite code"
          >
            <Copy size={14} /> {copied === "code" ? "Copied" : code}
          </button>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void share()} title="Share an invite link">
            <Share2 size={14} /> {copied === "link" ? "Link copied" : "Invite"}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            disabled={leaving}
            onClick={() => {
              if (!confirm("Leave this league? Your summary will be removed from its leaderboard.")) return;
              setLeaving(true);
              void leaveLeague(code)
                .catch(() => undefined)
                .finally(onLeave);
            }}
          >
            <LogOut size={14} /> Leave
          </button>
        </div>
      </div>
      {missing && !board ? (
        <span className="form-error">You&apos;re not on this league&apos;s leaderboard any more. Join again with the code {code}, or tap Leave to remove it.</span>
      ) : null}
      {!members && !missing && loading ? <Loading label="Loading leaderboard…" /> : null}
      {members && members.length === 1 ? (
        <span className="small muted">Just you so far. Tap Invite to send friends the link, or share the code {code}.</span>
      ) : null}
      {members && members.length > 1 ? (
        <div className="row gap-sm small" style={{ alignItems: "center" }}>
          <span id={`sort-${code}`} className="muted">
            Sort:
          </span>
          <div className="segmented segmented-sm" role="group" aria-labelledby={`sort-${code}`}>
            {(["discipline", "return"] as const).map((v) => (
              <button key={v} type="button" className={sort === v ? "active" : ""} aria-pressed={sort === v} data-testid={`league-sort-${v}`} onClick={() => setSort(v)}>
                {v === "discipline" ? "Discipline" : "Return"}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {members ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Member</th>
                <th>Discipline</th>
                <th style={{ textAlign: "right" }}>30-day return</th>
              </tr>
            </thead>
            <tbody>
              {ranked.map((m) => (
                <tr key={m.uid} data-testid="league-row" data-name={m.displayName}>
                  <td>{m.rank <= 3 ? <Medal size={16} aria-label={`Rank ${m.rank}`} className={`medal medal-${m.rank}`} /> : m.rank}</td>
                  <td>
                    {m.displayName}
                    {m.uid === board?.youId ? <span className="pill pill-primary pill-compact" style={{ marginLeft: 8 }}>You</span> : null}
                    {m.updatedAt ? <span className="small dim" style={{ display: "block" }}>updated {updatedAgo(m.updatedAt, now)}</span> : null}
                  </td>
                  <td data-testid="league-disc" title={m.updatedAt ? `As of ${new Date(m.updatedAt).toLocaleString()}` : undefined}>
                    <strong>{Number.isInteger(m.disciplineScore) ? m.disciplineScore : "—"}</strong>
                  </td>
                  <td style={{ textAlign: "right" }} className={m.monthlyReturnPct === null ? "dim" : m.monthlyReturnPct >= 0 ? "gain" : "loss"}>
                    {m.monthlyReturnPct === null ? "—" : formatPercent(m.monthlyReturnPct, true)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Panel>
  );
}
