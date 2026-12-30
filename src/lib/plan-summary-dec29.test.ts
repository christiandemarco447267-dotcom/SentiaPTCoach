// Dec 29, 2026: Settings → Plan & billing for complimentary access.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isComplimentary, planSummary } from "./plan-summary";

describe("planSummary", () => {
  it("comp Elite reads 'Elite · Complimentary' with no renewal date, price or cancel prompt", () => {
    const s = planSummary("elite", { status: "active", hasBilling: true, comp: true, renewsAt: "2027-01-20T00:00:00.000Z" });
    assert.equal(s.title, "Elite · Complimentary");
    assert.equal(s.price, "No charge");
    assert.doesNotMatch(s.detail, /Renews|Cancel|\$|2027/);
    assert.equal(isComplimentary("elite", { comp: true }), true);
  });
  it("paid and free plans are unchanged", () => {
    assert.match(planSummary("elite", { status: "active", renewsAt: "2027-01-20T12:00:00.000Z" }).detail, /^Renews on .*2027\. Cancel anytime\.$/);
    assert.ok(planSummary("base", { status: "past_due" }).detail.includes("didn't go through"));
    assert.match(planSummary("elite", { cancelAtPeriodEnd: true, renewsAt: "2027-01-20T12:00:00.000Z" }).detail, /^Cancelled\./);
    assert.equal(planSummary("free", null).title, "Free");
    assert.equal(planSummary("free", null).price, "$0");
    assert.equal(planSummary("elite", null).title, "Elite");
    // comp on a record whose plan is Free (never sent by the server) is ignored
    assert.equal(isComplimentary("free", { comp: true }), false);
  });
  it("Settings and Pricing use it (no checkout / switch buttons for plans comp covers)", () => {
    const panel = readFileSync("src/components/plan-billing.tsx", "utf8");
    assert.ok(panel.includes("planSummary(plan, billing)"));
    const pricing = readFileSync("src/components/pricing-view.tsx", "utf8");
    assert.ok(pricing.includes("isComplimentary(plan, billing) && planAtLeast(plan, id)"));
    assert.ok(pricing.includes("Your plan · Complimentary"));
  });
});
