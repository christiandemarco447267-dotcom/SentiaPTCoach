// /event — privacy-friendly usage counts. Only named events and a coarse page
// name are accepted; everything is folded into one aggregate counter document
// per day. No IPs, cookies, user IDs or free text are stored.
import type { Env } from "./env";
import { dayKey } from "./http";
import { trimTrailingSlashes } from "./text";

export const EVENT_NAMES = [
  "page_view",
  "trade_placed",
  "thesis_created",
  "time_machine_finished",
  "coach_asked",
  "feedback_sent",
] as const;
export type EventName = (typeof EVENT_NAMES)[number];

/** Pages we count views for. Anything else is folded into "other". */
export const KNOWN_PAGES = [
  "/",
  "/app",
  "/app/portfolio",
  "/app/trade",
  "/app/markets",
  "/app/watchlist",
  "/app/allocate",
  "/app/thesis",
  "/app/insights",
  "/app/coach",
  "/app/legends",
  "/app/time-machine",
  "/app/leagues",
  "/app/settings",
  "/privacy",
  "/terms",
] as const;

export type DayCounts = { day: string; events: Record<string, number>; pages: Record<string, number> };

export const MAX_BATCH = 25;

export function normalizePage(raw: unknown): string {
  if (typeof raw !== "string") return "other";
  const path = trimTrailingSlashes(raw.split(/[?#]/)[0]!) || "/";
  return (KNOWN_PAGES as readonly string[]).includes(path) ? path : "other";
}

/** Validate a batch → tallies to add. Invalid entries are dropped, not stored. */
export function tallyBatch(body: unknown): { events: Record<string, number>; pages: Record<string, number> } | null {
  if (!body || typeof body !== "object") return null;
  const list = (body as { events?: unknown }).events;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_BATCH) return null;
  const events: Record<string, number> = {};
  const pages: Record<string, number> = {};
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const name = (item as { name?: unknown }).name;
    if (typeof name !== "string" || !(EVENT_NAMES as readonly string[]).includes(name)) continue;
    events[name] = (events[name] ?? 0) + 1;
    if (name === "page_view") {
      const page = normalizePage((item as { page?: unknown }).page);
      pages[page] = (pages[page] ?? 0) + 1;
    }
  }
  return Object.keys(events).length ? { events, pages } : null;
}

export function mergeCounts(base: DayCounts, add: { events: Record<string, number>; pages: Record<string, number> }): DayCounts {
  const events = { ...base.events };
  const pages = { ...base.pages };
  for (const [k, v] of Object.entries(add.events)) events[k] = (events[k] ?? 0) + v;
  for (const [k, v] of Object.entries(add.pages)) pages[k] = (pages[k] ?? 0) + v;
  return { day: base.day, events, pages };
}

/** Flush a day's running total to KV at most this often (KV free plan: 1,000 writes a day). */
export const TALLY_FLUSH_MS = 10 * 60_000;

/**
 * Count a batch. With the DAY_TALLY Durable Object bound, every batch is added inside that day's
 * object, one after another, so simultaneous reports can't overwrite each other (F24); the object
 * writes the running total to KV at most every TALLY_FLUSH_MS. Without it (tests, local dev): one
 * KV read + write per batch, approximate under concurrency.
 */
export async function recordBatch(env: Env, add: { events: Record<string, number>; pages: Record<string, number> }, now: number): Promise<void> {
  if (!env.SENTIA_KV) throw new Error("storage not configured");
  const day = dayKey(now);
  if (env.DAY_TALLY) {
    const res = await env.DAY_TALLY.get(env.DAY_TALLY.idFromName(day)).fetch(`https://day-tally/${day}`, { method: "POST", body: JSON.stringify({ add, now }) });
    if (!res.ok) throw new Error(`day tally ${res.status}`);
    return;
  }
  const key = `ev:${day}`;
  const existing = (await env.SENTIA_KV.get(key, "json")) as DayCounts | null;
  const merged = mergeCounts(existing ?? { day, events: {}, pages: {} }, add);
  await env.SENTIA_KV.put(key, JSON.stringify(merged), { expirationTtl: 400 * 86_400 });
}

export async function readStats(env: Env, days: number, now: number): Promise<DayCounts[]> {
  if (!env.SENTIA_KV) return [];
  const out: DayCounts[] = [];
  for (let i = 0; i < days; i += 1) {
    const day = dayKey(now - i * 86_400_000);
    let doc = (await env.SENTIA_KV.get(`ev:${day}`, "json")) as DayCounts | null;
    // Today (and yesterday, until its last flush) can be newer in the tally than in KV.
    if (env.DAY_TALLY && i < 2) {
      const res = await env.DAY_TALLY.get(env.DAY_TALLY.idFromName(day)).fetch(`https://day-tally/${day}`).catch(() => null);
      if (res?.ok) doc = ((await res.json()) as DayCounts | null) ?? doc;
    }
    out.push(doc ?? { day, events: {}, pages: {} });
  }
  return out;
}

type TallyStorage = {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  setAlarm?(at: number): Promise<void>;
  getAlarm?(): Promise<number | null>;
};

/** One analytics day's counter (Durable Object named by the day). Adds run one after another. */
export class DayTally {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly state: { storage: TallyStorage },
    private readonly env: Env,
  ) {}

  private async load(day: string): Promise<DayCounts> {
    const own = await this.state.storage.get<DayCounts>("counts");
    if (own) return own;
    // First batch of the day on this object: start from whatever KV already holds (older Worker versions).
    const kvDoc = this.env.SENTIA_KV ? ((await this.env.SENTIA_KV.get(`ev:${day}`, "json")) as DayCounts | null) : null;
    return kvDoc ?? { day, events: {}, pages: {} };
  }

  async flush(day?: string): Promise<void> {
    const counts = await this.state.storage.get<DayCounts>("counts");
    if (!counts || !this.env.SENTIA_KV || (day && counts.day !== day)) return;
    await this.env.SENTIA_KV.put(`ev:${counts.day}`, JSON.stringify(counts), { expirationTtl: 400 * 86_400 });
    await this.state.storage.put("flushedAt", Date.now());
  }

  async alarm(): Promise<void> {
    await this.flush();
  }

  async fetch(request: Request): Promise<Response> {
    const day = new URL(request.url).pathname.slice(1);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return new Response("bad request", { status: 400 });
    if (request.method === "GET") return Response.json((await this.state.storage.get<DayCounts>("counts")) ?? null);
    const body = (await request.json()) as { add: { events: Record<string, number>; pages: Record<string, number> } };
    const run = this.queue.then(async () => {
      const merged = mergeCounts(await this.load(day), body.add);
      await this.state.storage.put("counts", merged);
      const storage = this.state.storage;
      if (storage.setAlarm && storage.getAlarm && (await storage.getAlarm()) === null) await storage.setAlarm(Date.now() + TALLY_FLUSH_MS);
      return merged;
    });
    this.queue = run.catch(() => undefined);
    await run;
    return new Response(null, { status: 204 });
  }
}
