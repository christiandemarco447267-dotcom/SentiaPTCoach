import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { accountDeviceKeys, applyExtras, buildPayload } from "./account-sync";
import { cleanDays, DISCIPLINE_DAYS_MAX, disciplineDaysKey, mergeDisciplineDays, readDisciplineDays, recordDisciplineDay } from "./weekly-recap";
import { createInitialState } from "./storage";
import { FEATURES, PLANS, COMPARISON, PRICING_FAQ } from "./plans";
import { must } from "./test-must";

class Mem {
  map = new Map<string, string>();
  writes = 0;
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.writes += 1;
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

const day = (d: string) => new Date(`${d}T12:00:00`).getTime();

test("one Discipline Score per day, written only when it changes, capped at 21 days", () => {
  const s = new Mem();
  assert.equal(recordDisciplineDay(s, "u1", 70.4, day("2026-12-20")), true);
  assert.equal(recordDisciplineDay(s, "u1", 70, day("2026-12-20")), false);
  assert.equal(s.writes, 1);
  assert.equal(recordDisciplineDay(s, "u1", 74, day("2026-12-20")), true);
  assert.deepEqual(readDisciplineDays(s, "u1"), [{ d: "2026-12-20", s: 74 }]);
  for (let i = 1; i <= 30; i += 1) recordDisciplineDay(s, "u1", 50 + (i % 10), day("2026-12-20") + i * 86_400_000);
  const days = readDisciplineDays(s, "u1");
  assert.equal(days.length, DISCIPLINE_DAYS_MAX);
  assert.ok(days.every((x, i) => i === 0 || x.d > must(days[i - 1]).d));
  assert.equal(recordDisciplineDay(null, "u1", 5), false);
});

test("cleanDays drops junk and merges devices (this device wins on the same day)", () => {
  assert.deepEqual(cleanDays([{ d: "2026-12-01", s: 101 }, { d: "nope", s: 5 }, { d: "2026-12-02", s: 7.5 }, null, { d: "2026-12-03", s: 9 }]), [{ d: "2026-12-03", s: 9 }]);
  const s = new Mem();
  recordDisciplineDay(s, "u2", 60, day("2026-12-19"));
  mergeDisciplineDays(s, "u2", [{ d: "2026-12-12", s: 55 }, { d: "2026-12-19", s: 40 }]);
  assert.deepEqual(readDisciplineDays(s, "u2"), [{ d: "2026-12-12", s: 55 }, { d: "2026-12-19", s: 60 }]);
});

test("the history rides along with the normal cloud save and is restored on another device", () => {
  const s = new Mem();
  const state = createInitialState();
  assert.equal(buildPayload(state, "u3", s).extras, undefined);
  recordDisciplineDay(s, "u3", 66, day("2026-12-18"));
  const payload = buildPayload(state, "u3", s);
  assert.deepEqual(payload.extras?.discipline, { days: [{ d: "2026-12-18", s: 66 }] });
  const other = new Mem();
  applyExtras(payload, "u3", other);
  assert.deepEqual(readDisciplineDays(other, "u3"), [{ d: "2026-12-18", s: 66 }]);
  assert.ok(accountDeviceKeys("u3").includes(disciplineDaysKey("u3")), "sign-out clears it");
});

test("free league joins: Elite creates, every plan joins (copy and gating)", () => {
  assert.equal(FEATURES.leagues.plan, "elite");
  assert.match(FEATURES.leagues.blurb, /join free/i);
  assert.ok(PLANS.free.highlights.some((h) => /join friends' leagues/i.test(h)));
  const row = COMPARISON.flatMap((g) => g.rows).find((r) => r.label === "Leagues with friends");
  assert.deepEqual(row && [row.free, row.base, row.elite], ["Join by invite", "Join by invite", "Create + join"]);
  assert.ok(PRICING_FAQ.some((f) => /friends need Elite/.test(f.q)));
  const view = readFileSync(join(process.cwd(), "src", "components", "leagues-view.tsx"), "utf8");
  assert.doesNotMatch(view, /LockedPage/);
  const faq = readFileSync(join(process.cwd(), "worker", "src", "support-faq.json"), "utf8");
  assert.match(faq, /Free, Base or Elite\) can join/);
  assert.match(faq, /"id": "weekly-recap"/);
});

test("Settings has the opt-in recap toggle, default off", () => {
  const settings = readFileSync(join(process.cwd(), "src", "components", "settings-view.tsx"), "utf8");
  assert.match(settings, /<RecapEmailSettings \/>/);
  const toggle = readFileSync(join(process.cwd(), "src", "components", "recap-email-settings.tsx"), "utf8");
  assert.match(toggle, /recap-email-panel/);
  assert.match(toggle, /aria-checked=\{status\?\.enabled === true\}/);
  assert.match(toggle, /Weekly recap email/);
});
