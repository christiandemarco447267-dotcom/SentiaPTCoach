// Dec 28, 2026: the public FAQ page (/faq) and its links in the site header, footers and app menus.
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { allFaqEntries, FAQ_CONTACT_EMAIL, FAQ_SECTIONS, faqJsonLd, faqParts, faqPlainText, filterFaq, jsonLdScript } from "./faq";
import { NAV_PAGES, paletteResults, visibleNav } from "./nav";
import { FREE_COACH_PER_DAY, PLANS } from "./plans";
import { LIMITS } from "./validation";

const root = process.cwd();
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

test("FAQ: the /faq route exists, is static, has its own title and description, and works signed out", () => {
  const page = read("src/app/faq/page.tsx");
  assert.match(page, /pageMetadata\("\/faq"/);
  assert.match(page, /title: "FAQ"/);
  assert.match(page, /description:/);
  assert.match(page, /<LegalPage /, "uses the public dark-glass page layout (no app shell, no sign-in)");
  assert.doesNotMatch(page, /useAuth|AuthGate|"use client"/, "server page: pre-rendered into the static export");
  assert.ok(existsSync(path.join(root, "src/components/faq-browser.tsx")));
});

test("FAQ: sections, questions and required topics", () => {
  const entries = allFaqEntries();
  assert.ok(FAQ_SECTIONS.length >= 8, `sections: ${FAQ_SECTIONS.length}`);
  assert.ok(entries.length >= 25, `questions: ${entries.length}`);
  const ids = entries.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, "question ids are unique (they are #anchors)");
  assert.equal(new Set(FAQ_SECTIONS.map((s) => s.id)).size, FAQ_SECTIONS.length);
  const all = entries.map((e) => `${e.q} ${faqPlainText(e.a)}`).join("\n");
  for (const needle of [
    "not a broker", "financial advice", PLANS.elite.priceLabel, PLANS.base.priceLabel, "Finnhub", "Demo", "0.05%", "Realistic mode",
    "limit order", "stop order", "9:30 AM", "holidays", "up to 10 times", "Past runs", "Compare runs", "Reset workspace",
    "report card", "recap", "plan streak", "Daily check-in reminder", "Creating a league needs Elite", "Discipline Score",
    `${FREE_COACH_PER_DAY} AI coach chats a day`, "Junk", "no-reply@sentiacoach.com", "Do Not Track", "Global Privacy Control",
    "Delete my data", "Manage billing", FAQ_CONTACT_EMAIL, "support@sentiacoach.com",
  ]) assert.ok(all.includes(needle), `FAQ mentions ${needle}`);
});

test("FAQ: facts match the code they describe", () => {
  const all = allFaqEntries().map((e) => e.a).join("\n");
  assert.equal(LIMITS.maxTxEdits, 10);
  assert.equal(LIMITS.slippageDefaultPct, 0.05);
  assert.equal(LIMITS.commissionMax, 10);
  assert.equal(LIMITS.slippageMaxPct, 1);
  assert.equal(LIMITS.maxPastRuns, 5);
  assert.equal(LIMITS.minStartingSize, 1_000);
  assert.equal(LIMITS.maxStartingSize, 1_000_000);
  assert.match(all, /\$0–\$10/);
  assert.match(all, /0–1%/);
  assert.match(all, /up to 5 are kept/);
  assert.match(all, /within 20% of the original/);
  assert.equal(LIMITS.tradeEditBand, 0.2);
});

test("FAQ: links in answers are site paths or mailto, and every site path is a real page", () => {
  for (const e of allFaqEntries()) {
    for (const part of faqParts(e.a)) {
      if (!part.href) {
        assert.ok(!/\]\(/.test(part.text), `${e.id}: a link didn't parse`);
        continue;
      }
      if (part.href.startsWith("mailto:")) continue;
      const route = part.href.split("#")[0]!.replace(/^\//, "");
      assert.ok(existsSync(path.join(root, "src/app", route, "page.tsx")), `${e.id}: ${part.href} is a page`);
    }
  }
  for (const href of ["/privacy", "/delete-account", "/subscriptions#refunds", "/terms"]) {
    assert.ok(allFaqEntries().some((e) => faqParts(e.a).some((p) => p.href === href)), `links ${href}`);
  }
});

test("FAQ: faqParts refuses unsafe links and keeps the text", () => {
  assert.deepEqual(faqParts("a [x](javascript:alert(1)) b").map((p) => p.href), [undefined, undefined, undefined]);
  assert.deepEqual(faqParts("[x](//evil.example)")[0], { text: "[x](//evil.example)" });
  assert.deepEqual(faqParts("see [Privacy](/privacy)."), [{ text: "see " }, { text: "Privacy", href: "/privacy" }, { text: "." }]);
  assert.equal(faqPlainText("see [Privacy](/privacy)."), "see Privacy.");
  assert.equal(faqPlainText("unclosed [x](/a"), "unclosed [x](/a");
  const big = "[".repeat(50_000) + "](" + ")".repeat(10);
  const t = Date.now();
  faqParts(big);
  assert.ok(Date.now() - t < 500, "linear on hostile input");
});

test("FAQ: search filters by every word, across sections", () => {
  assert.equal(filterFaq("").length, FAQ_SECTIONS.length);
  const refund = filterFaq("refund");
  assert.ok(refund.some((s) => s.items.some((i) => i.id === "refunds")));
  const code = filterFaq("didn't get code");
  assert.ok(code.some((s) => s.items.some((i) => i.id === "no-code")));
  const slip = filterFaq("REALISTIC slippage");
  assert.ok(slip.flatMap((s) => s.items).every((i) => /realistic/i.test(i.q + i.a)));
  assert.deepEqual(filterFaq("zzqqxx"), []);
  assert.ok(filterFaq("leagues").length >= 1);
});

test("FAQ: FAQPage structured data is plain text and can't close its script tag", () => {
  const data = faqJsonLd() as { "@type": string; mainEntity: { name: string; acceptedAnswer: { text: string } }[] };
  assert.equal(data["@type"], "FAQPage");
  assert.equal(data.mainEntity.length, allFaqEntries().length);
  assert.ok(data.mainEntity.every((q) => !q.acceptedAnswer.text.includes("](")));
  const s = jsonLdScript({ a: "</script><b>&" });
  assert.ok(!s.includes("<") && !s.includes(">"));
  assert.deepEqual(JSON.parse(s), { a: "</script><b>&" });
  // The site CSP already allows inline scripts ('unsafe-inline' for Next), so no CSP change is needed.
  assert.match(read("hosting/_headers"), /script-src 'self' 'unsafe-inline'/);
});

test("FAQ: linked from the public header, phone menu, footers, legal pages and the sitemap", () => {
  const header = read("src/components/landing-header.tsx");
  assert.equal((header.match(/href="\/faq"/g) ?? []).length, 2, "wide header + phone menu");
  const footer = read("src/components/site-footer.tsx");
  assert.ok((footer.match(/href="\/faq"/g) ?? []).length >= 3, "site footer, app legal footer, auth footer");
  // Dec 30, 2026: legal/FAQ/About pages share the landing header (which carries the FAQ link).
  assert.match(read("src/components/legal-page.tsx"), /<LandingHeader /);
  assert.match(read("src/app/support/page.tsx"), /href="\/faq"/);
  assert.match(read("src/app/sitemap.ts"), /path: "\/faq"/);
});

test("FAQ + About: in the app sidebar, phone drawer and / search, between Leagues and Settings", () => {
  const hrefs = NAV_PAGES.map((p) => p.href);
  const i = hrefs.indexOf("/faq");
  assert.ok(i > 0);
  assert.equal(hrefs[i - 1], "/app/leagues");
  assert.equal(hrefs[i + 1], "/about");
  assert.equal(hrefs[i + 2], "/app/settings");
  assert.ok(visibleNav(false).some((p) => p.href === "/faq"), "shown even without accounts");
  assert.ok(visibleNav(true).some((p) => p.href === "/faq"));
  assert.equal(paletteResults("faq", false)[0]?.href, "/faq");
  assert.ok(paletteResults("help", true).some((r) => r.href === "/faq"));
  assert.match(read("src/components/app-shell.tsx"), /"\/faq": CircleHelp/);
  assert.match(read("src/components/app-shell.tsx"), /"\/about": Info/);
  assert.ok(visibleNav(false).some((p) => p.href === "/about"));
  assert.equal(paletteResults("about", false)[0]?.href, "/about");
});

import { ABOUT_CONTACT_EMAIL, FOUNDER_HEADING, FOUNDER_TEXT } from "./about";

test("About: the /about route is a static public page with its own title and description", () => {
  const page = read("src/app/about/page.tsx");
  assert.match(page, /pageMetadata\("\/about"/);
  assert.match(page, /title: "About",/);
  assert.match(page, /<LegalPage /);
  assert.doesNotMatch(page, /useAuth|AuthGate|"use client"/);
  for (const h of ["What Sentia is, and why it exists", "How it works", "What Sentia is not", "Contact"]) assert.ok(page.includes(h), h);
  for (const href of ["/terms", "/privacy", "/faq", "/pricing"]) assert.ok(page.includes(`href="${href}"`), href);
  assert.match(page, /Not a brokerage/);
  assert.match(page, /Not investment advice/);
});

test("About: founder text says only what Christian approved (no employer, address or age)", () => {
  assert.equal(FOUNDER_HEADING, "Built by Christian DeMarco");
  assert.equal(ABOUT_CONTACT_EMAIL, "christian@sentiacoach.com");
  for (const s of ["Washington, DC area (Maryland)", "8 years", "B2B sales and tech", "Artificial Intelligence", "UMGC", "before risking real money"]) {
    assert.ok(FOUNDER_TEXT.includes(s), s);
  }
  assert.doesNotMatch(FOUNDER_TEXT, /\b(19|20)\d\d\b/, "no birth year");
  const page = read("src/app/about/page.tsx") + FOUNDER_TEXT;
  for (const bad of [/comcast/i, /silver spring/i, /university blvd/i, /years old/i, /\bage\b/i, /phone/i]) assert.doesNotMatch(page, bad);
});

test("About: linked next to FAQ in the header, phone menu, footers, legal pages and sitemap", () => {
  assert.equal((read("src/components/landing-header.tsx").match(/href="\/about"/g) ?? []).length, 2);
  assert.equal((read("src/components/site-footer.tsx").match(/href="\/about"/g) ?? []).length, 3);
  assert.match(read("src/components/legal-page.tsx"), /<LandingHeader /);
  assert.match(read("src/app/sitemap.ts"), /path: "\/about"/);
});
