// Dec 28, 2026: private usage stats — funnel steps, feature use and day-7 return by first-seen week,
// all as anonymous daily counters (no IDs, IPs, cookies or free text).
import { describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { MAX_COHORT_KEYS, mergeCounts, tallyBatch } from "../src/events";
import { cohortKey, summarize } from "../src/usage";
import { ctx, FakeKV, makeEnv, PAGES } from "./helpers";

const NOW = Date.parse("Mon 2026-12-28 11:00 AM EST (UTC-05:00)");
const ADMIN = "a-very-long-admin-token-123";
const beacon = (body: unknown) =>
  // What navigator.sendBeacon sends: text/plain, no cookies, no Authorization.
  new Request("https://api.test/event", { method: "POST", headers: { "Content-Type": "text/plain;charset=UTF-8", Origin: PAGES, "CF-Connecting-IP": "203.0.113.9" }, body: JSON.stringify(body) });

describe("usage events", () => {
  it("accepts funnel, feature and visit events; drops unknown names and junk buckets", () => {
    const t = tallyBatch({
      events: [
        { name: "funnel_landing" },
        { name: "funnel_first_trade" },
        { name: "report_card_viewed" },
        { name: "league_joined" },
        { name: "share_used" },
        { name: "visit", cohort: "2026-W52", bucket: "d7-13" },
        { name: "visit", cohort: "2026-W52", bucket: "d7-13", uid: "u_abc" },
        { name: "visit", cohort: "jane@example.com", bucket: "d0" },
        { name: "visit", cohort: "2026-W60", bucket: "d0" },
        { name: "visit", cohort: "2026-W51", bucket: "forever" },
        { name: "funnel_hacked" },
        { name: "page_view", page: "/app/report-card" },
      ],
    });
    expect(t).toEqual({
      events: { funnel_landing: 1, funnel_first_trade: 1, report_card_viewed: 1, league_joined: 1, share_used: 1, visit: 5, page_view: 1 },
      pages: { "/app/report-card": 1 },
      cohorts: { "2026-W52|d7-13": 2 },
    });
    expect(cohortKey({ cohort: "2027-W01", bucket: "d30+" })).toBe("2027-W01|d30+");
  });

  it("old batches without visits keep the old document shape", () => {
    expect(tallyBatch({ events: [{ name: "trade_placed" }] })).toEqual({ events: { trade_placed: 1 }, pages: {} });
    expect(mergeCounts({ day: "2026-12-28", events: { a: 1 }, pages: {} }, { events: { a: 1 }, pages: {} })).toEqual({ day: "2026-12-28", events: { a: 2 }, pages: {} });
  });

  it("caps the distinct week|bucket pairs one day can hold", () => {
    let doc = { day: "2026-12-28", events: {}, pages: {}, cohorts: {} as Record<string, number> };
    for (let i = 0; i < MAX_COHORT_KEYS + 50; i += 1) doc = mergeCounts(doc, { events: {}, pages: {}, cohorts: { [`k${i}|d0`]: 1 } }) as typeof doc;
    expect(Object.keys(doc.cohorts).length).toBe(MAX_COHORT_KEYS + 1);
    expect(doc.cohorts["other|other"]).toBe(50);
  });

  it("a beacon (text/plain) is counted; the owner reads totals with a summary; nothing identifying is stored", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ADMIN_TOKEN: ADMIN }, kv);
    const r1 = await handle(beacon({ events: [{ name: "funnel_landing" }, { name: "funnel_guest_start" }, { name: "page_view", page: "/app?x=1" }, { name: "visit", cohort: "2026-W52", bucket: "d0" }] }), env, ctx, fetch, NOW);
    expect(r1.status).toBe(204);
    await handle(beacon({ events: [{ name: "funnel_landing" }, { name: "coach_asked" }, { name: "league_created" }, { name: "visit", cohort: "2026-W51", bucket: "d7-13" }, { name: "funnel_day7_return" }] }), env, ctx, fetch, NOW);
    const unauth = await handle(new Request("https://api.test/stats?days=2"), env, ctx, fetch, NOW);
    expect(unauth.status).toBe(401);
    const res = await handle(new Request("https://api.test/stats?days=2", { headers: { Authorization: `Bearer ${ADMIN}` } }), env, ctx, fetch, NOW);
    const body = (await res.json()) as { days: unknown[]; summary: ReturnType<typeof summarize> };
    expect(body.summary.funnel).toEqual([
      { step: "landing", devices: 2 },
      { step: "signup", devices: 0 },
      { step: "guest_start", devices: 1 },
      { step: "setup_done", devices: 0 },
      { step: "setup_skipped", devices: 0 },
      { step: "first_trade", devices: 0 },
      { step: "day7_return", devices: 1 },
    ]);
    expect(body.summary.features).toMatchObject({ coach_asked: 1, league_created: 1, report_card_viewed: 0 });
    expect(body.summary.pageViews).toEqual({ "/app": 1 });
    expect(body.summary.returns).toEqual({ "2026-W52": { d0: 1 }, "2026-W51": { "d7-13": 1 } });
    const stored = JSON.stringify([...kv.store.entries()]);
    expect(stored).not.toContain("203.0.113.9");
    expect(stored).not.toMatch(/u_[A-Za-z0-9]/);
  });
});
