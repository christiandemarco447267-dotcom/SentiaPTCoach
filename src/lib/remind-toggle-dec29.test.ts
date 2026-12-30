// Dec 29, 2026: "Remind me" on the Daily check-in card, one Notifications section in Settings,
// and settings requests that time out instead of leaving a switch on "Saving…".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { reminderAvailability, reminderHelp, reminderSummary, withTimeout, REMINDER_TIMEOUT_MS } from "./check-in-reminder";
import { timeoutSignal, RECAP_TIMEOUT_MS } from "./weekly-recap";
import { FAQ_SECTIONS } from "./faq";
import { faqById, bestFaq } from "./support-faq";

const read = (f: string) => readFileSync(path.join(process.cwd(), f), "utf8");

test("availability: iPhone outside the Home Screen, unsupported, blocked, signed out, ok", () => {
  const base = { supported: true, iosHomeScreen: false, permission: "default" as const, signedIn: true };
  assert.equal(reminderAvailability(base), "ok");
  assert.equal(reminderAvailability({ ...base, permission: "granted" }), "ok");
  assert.equal(reminderAvailability({ ...base, supported: false, iosHomeScreen: true, permission: "unsupported" }), "ios-home-screen");
  assert.equal(reminderAvailability({ ...base, supported: false, permission: "unsupported" }), "unsupported");
  assert.equal(reminderAvailability({ ...base, permission: "denied" }), "denied");
  assert.equal(reminderAvailability({ ...base, signedIn: false }), "signed-out");
  // blocked beats signed out: signing in wouldn't help
  assert.equal(reminderAvailability({ ...base, permission: "denied", signedIn: false }), "denied");
  assert.match(reminderHelp("ios-home-screen"), /On iPhone, add Sentia to your Home Screen to get reminders/);
  assert.match(reminderHelp("denied"), /blocked.*settings/i);
  assert.match(reminderHelp("signed-out"), /Sign in/);
  assert.equal(reminderHelp("ok"), "");
});

test("summary line reads 'Weekdays 4:30 PM ET'", () => {
  assert.equal(reminderSummary("1630"), "Weekdays 4:30 PM ET");
  assert.equal(reminderSummary("2100"), "Weekdays 9:00 PM ET");
});

test("withTimeout rejects with a plain message and passes results through", async () => {
  assert.ok(REMINDER_TIMEOUT_MS >= 10_000 && REMINDER_TIMEOUT_MS <= 15_000);
  assert.equal(await withTimeout(Promise.resolve(5), 50), 5);
  await assert.rejects(withTimeout(new Promise(() => undefined), 20), /took too long/);
  await assert.rejects(withTimeout(Promise.reject(new Error("nope")), 50), /nope/);
});

test("timeoutSignal aborts after the time or with the caller's signal", async () => {
  assert.ok(RECAP_TIMEOUT_MS >= 10_000 && RECAP_TIMEOUT_MS <= 15_000);
  const s = timeoutSignal(10);
  assert.equal(s.aborted, false);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(s.aborted, true);
  const c = new AbortController();
  const s2 = timeoutSignal(10_000, c.signal);
  c.abort();
  assert.equal(s2.aborted, true);
});

test("every settings request has a timeout (reminder, background alerts, recap)", () => {
  assert.match(read("src/lib/check-in-reminder.ts"), /signal: ctrl\.signal/);
  assert.match(read("src/lib/check-in-reminder.ts"), /withTimeout\(ensurePushSubscription\(\)\)/);
  assert.match(read("src/lib/push.ts"), /signal: ctrl\.signal/);
  assert.match(read("src/lib/push.ts"), /PUSH_TIMEOUT_MS/);
  assert.match(read("src/lib/weekly-recap.ts"), /timeoutSignal\(RECAP_TIMEOUT_MS/);
  // busy always ends (finally), so "Saving…" can't stick
  for (const f of ["src/components/check-in-reminder-toggle.tsx", "src/components/recap-email-settings.tsx", "src/components/settings-extras.tsx"]) {
    const src = read(f);
    assert.match(src, /Saving…/, f);
    assert.match(src, /finally \{\s*setBusy\(false\)/, f);
  }
});

test("Home card has Remind me; Settings groups notifications in one section", () => {
  assert.match(read("src/components/daily-check-in.tsx"), /<CheckInReminderToggle \/>/);
  const settings = read("src/components/settings-view.tsx");
  const section = settings.slice(settings.indexOf('id="notifications"'), settings.indexOf("</section>"));
  for (const c of ["<CheckInReminderSettings />", "<NotificationSettings />", "<RecapEmailSettings />"]) assert.ok(section.includes(c), c);
  // no new server-side storage: the card uses the same enable/disable as Settings
  assert.match(read("src/components/check-in-reminder-toggle.tsx"), /enableReminder\(nextSlot\)/);
});

test("FAQ (site + help chat) covers Remind me and the Notifications section", () => {
  const items = FAQ_SECTIONS.flatMap((s) => s.items);
  const reminder = items.find((i) => i.id === "reminder");
  assert.match(reminder?.a ?? "", /Remind me/);
  assert.match(reminder?.a ?? "", /Settings → Notifications/);
  assert.ok(items.some((i) => i.id === "notifications"));
  assert.match(faqById("notifications")?.a ?? "", /Remind me/);
  assert.equal(bestFaq("how do I turn on notifications")?.faq.id, "notifications");
});
