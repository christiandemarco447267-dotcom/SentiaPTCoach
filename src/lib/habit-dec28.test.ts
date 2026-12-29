// Dec 28, 2026: daily check-in, plan streak (market days only), reminder slots, share-card streak.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  bestPlanStreak,
  checkInPrompt,
  checkInReflection,
  checkInTarget,
  isMarketDate,
  nextMarketDate,
  planStreak,
  previousMarketDate,
  readLocalReminder,
  REMINDER_SLOTS,
  REMINDER_STORAGE_KEY,
  slotLabel,
  withCheckIn,
  type CheckIn,
} from "./check-in";
import { buy, createInitialState, recordCheckIn, sell } from "./storage";
import { tradeCardData } from "./share-card";
import { AppStateSchema } from "./types";
import { must } from "./test-must";

// 4:45 PM ET on a given New York date (EST, UTC-5, in Dec/Jan).
const at = (date: string, hhmm = "16:45") => Date.parse(`${date}T${hhmm}:00-05:00`);
const ci = (date: string, followed = true): CheckIn => ({ date, followed, at: `${date}T21:45:00.000Z` });

test("market calendar: weekends and NYSE holidays are skipped", () => {
  assert.equal(isMarketDate("2026-12-28"), true); // Mon
  assert.equal(isMarketDate("2026-12-26"), false); // Sat
  assert.equal(isMarketDate("2026-12-25"), false); // Christmas
  assert.equal(isMarketDate("2026-12-24"), true); // early close still counts
  assert.equal(previousMarketDate("2026-12-28"), "2026-12-24"); // over the weekend + Christmas
  assert.equal(nextMarketDate("2026-12-31"), "2027-01-04"); // over New Year's Day + weekend
});

test("plan streak counts market days in a row and never breaks on weekends or holidays", () => {
  const list = [ci("2026-12-21"), ci("2026-12-22"), ci("2026-12-23"), ci("2026-12-24")];
  // Saturday Dec 26 and Monday morning Dec 28 (today not checked in yet): still 4.
  assert.equal(planStreak(list, at("2026-12-26", "10:00")), 4);
  assert.equal(planStreak(list, at("2026-12-28", "09:00")), 4);
  // Monday checked in: 5.
  assert.equal(planStreak([...list, ci("2026-12-28")], at("2026-12-28")), 5);
  // Tuesday with Monday missed: broken.
  assert.equal(planStreak(list, at("2026-12-29")), 0);
  // A "no" breaks it.
  assert.equal(planStreak([...list, ci("2026-12-28", false)], at("2026-12-28")), 0);
  assert.equal(planStreak([ci("2026-12-23", false), ci("2026-12-24")], at("2026-12-28")), 1);
  assert.equal(bestPlanStreak([...list, ci("2026-12-28", false), ci("2026-12-29")]), 4);
  assert.equal(planStreak([], at("2026-12-28")), 0);
});

test("check-in target: today on a market day, a catch-up for the last market day otherwise", () => {
  const s = createInitialState();
  assert.deepEqual(checkInTarget(s, at("2026-12-28")), { date: "2026-12-28", today: true, done: null });
  assert.deepEqual(checkInTarget(s, at("2026-12-26", "11:00")), { date: "2026-12-24", today: false, done: null });
  const after = recordCheckIn(s, { date: "2026-12-24", followed: true, note: "  waited for my price  " }, at("2026-12-26"));
  const t = checkInTarget(after, at("2026-12-26", "11:00"));
  assert.equal(t.done?.followed, true);
  assert.equal(t.done?.note, "waited for my price");
});

test("withCheckIn: market days only, not in the future, one per day, capped", () => {
  assert.throws(() => withCheckIn([], { date: "2026-12-26", followed: true }, at("2026-12-28")), /market days only/);
  assert.throws(() => withCheckIn([], { date: "2026-12-29", followed: true }, at("2026-12-28")), /hasn't happened/);
  const a = withCheckIn([], { date: "2026-12-28", followed: true }, at("2026-12-28"));
  const b = withCheckIn(a, { date: "2026-12-28", followed: false, note: "chased a gap" }, at("2026-12-28", "17:00"));
  assert.equal(b.length, 1);
  assert.equal(must(b[0]).followed, false);
  let many: CheckIn[] = [];
  let d = "2026-01-02";
  for (let i = 0; i < 200; i += 1) {
    many = withCheckIn(many, { date: d, followed: true }, at("2026-12-28"));
    d = nextMarketDate(d);
    if (d > "2026-12-28") break;
  }
  assert.equal(many.length, 130);
});

test("check-ins save inside achievements (optional, schema version unchanged) and validate", () => {
  const s = createInitialState();
  const next = recordCheckIn(s, { date: "2026-12-28", followed: true }, at("2026-12-28"));
  assert.equal(next.version, s.version);
  const parsed = AppStateSchema.safeParse(next);
  assert.ok(parsed.success);
  assert.equal(parsed.data.achievements.checkIns?.length, 1);
  // Older saves without the field load fine.
  assert.ok(AppStateSchema.safeParse(s).success);
  assert.equal(s.achievements.checkIns, undefined);
});

test("prompt is templated from the user's own trades and plan", () => {
  let s = createInitialState();
  const day = "2026-12-28";
  // No buys or sells at all (the starter workspace's demo buys are stamped "now", which is New York's Dec 28
  // between 7 PM and midnight ET even though the UTC date is already Dec 29: filtering by UTC date failed then).
  const noTrades = checkInPrompt({ ...s, transactions: s.transactions.filter((t) => t.type !== "buy" && t.type !== "sell") }, { date: day, today: true });
  assert.match(noTrades.question, /^No trades today\. Did you stick to your plan\?$/);
  assert.match(must(noTrades.context[0]), /Sitting out counts/);
  s = buy(s, { symbol: "AAPL", shares: 2, price: 344 }, "", { plan: { why: "Earnings beat", exit: "Sell at $380 or below $320", risk: 50 } });
  const tx = must(s.transactions.at(-1));
  const stamped = { ...s, transactions: [...s.transactions.slice(0, -1), { ...tx, createdAt: "2026-12-28T15:30:00.000Z" }] };
  const p = checkInPrompt(stamped, { date: day, today: true });
  assert.equal(p.question, "Did today's trades follow your plan?");
  assert.match(must(p.context[0]), /Bought 2 .*AAPL at \$344\.00/);
  assert.equal(p.context[1], "Your exit plan: Sell at $380 or below $320");
  const catchUp = checkInPrompt(stamped, { date: day, today: false });
  assert.equal(catchUp.question, "Did Monday's trades follow your plan?");
  assert.match(checkInReflection(true, 5), /5 market days in a row/);
  assert.match(checkInReflection(false, 0), /fresh streak/);
});

test("reminder slots are after the close and match the Worker's", () => {
  assert.ok(REMINDER_SLOTS.every((s) => Number(s) >= 1630));
  assert.equal(slotLabel("1630"), "4:30 PM ET");
  assert.equal(slotLabel("2100"), "9:00 PM ET");
  const worker = readFileSync(path.join(process.cwd(), "worker/src/checkin-reminder.ts"), "utf8");
  const m = /REMINDER_SLOTS = (\[[^\]]+\])/.exec(worker);
  assert.deepEqual(JSON.parse(must(m?.[1] ?? undefined)), [...REMINDER_SLOTS]);
  const fake = (v: string | null) => ({ getItem: (k: string) => (k === REMINDER_STORAGE_KEY ? v : null) });
  assert.equal(readLocalReminder(fake(null)), null);
  assert.equal(readLocalReminder(fake("{bad")), null);
  assert.equal(readLocalReminder(fake(JSON.stringify({ slot: "0900", syncedAt: 1 }))), null);
  assert.deepEqual(readLocalReminder(fake(JSON.stringify({ slot: "1800", syncedAt: 5 }))), { slot: "1800", syncedAt: 5 });
});

test("share card carries the plan streak", () => {
  let s = createInitialState();
  s = buy(s, { symbol: "MSFT", shares: 1, price: 400 });
  s = sell(s, { symbol: "MSFT", shares: 1, price: 420 });
  const sellTx = must(s.transactions.at(-1));
  assert.equal(tradeCardData(s, sellTx.id, at("2026-12-28"))?.planStreak, 0);
  s = recordCheckIn(s, { date: "2026-12-24", followed: true }, at("2026-12-28"));
  s = recordCheckIn(s, { date: "2026-12-28", followed: true }, at("2026-12-28"));
  assert.equal(tradeCardData(s, sellTx.id, at("2026-12-28"))?.planStreak, 2);
});

test("Home shows the check-in card; Settings has the reminder (off by default); push keeps the reminder's subscription", () => {
  const read = (p: string) => readFileSync(path.join(process.cwd(), p), "utf8");
  assert.match(read("src/components/dashboard-home.tsx"), /<DailyCheckIn \/>/);
  assert.match(read("src/components/settings-view.tsx"), /<CheckInReminderSettings \/>/);
  const push = read("src/lib/push.ts");
  assert.match(push, /readLocalReminder/);
  assert.match(read("src/lib/check-in-reminder.ts"), /aria-checked|enableReminder/);
});
