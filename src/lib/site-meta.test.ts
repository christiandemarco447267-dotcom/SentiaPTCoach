import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalUrl, pageMetadata, SITE_URL } from "./site";
import { must } from "./test-must";

test("canonical URLs point at sentiacoach.com and honour the trailing-slash export", () => {
  assert.equal(SITE_URL, "https://sentiacoach.com/");
  assert.equal(canonicalUrl("/", true), "https://sentiacoach.com/");
  assert.equal(canonicalUrl("/privacy", true), "https://sentiacoach.com/privacy/");
  assert.equal(canonicalUrl("/app/trade/", false), "https://sentiacoach.com/app/trade");
});

test("page metadata carries its own canonical and share card", () => {
  const m = pageMetadata("/terms", { title: "Terms and Conditions", description: "Rules." });
  assert.match(String(m.alternates.canonical), /^https:\/\/sentiacoach\.com\/terms\/?$/);
  assert.equal(m.openGraph.url, m.alternates.canonical);
  assert.equal(m.openGraph.title, "Terms and Conditions · Sentia");
  assert.equal(m.twitter.card, "summary_large_image");
  assert.match(must(m.openGraph.images[0]).url, /^https:\/\/sentiacoach\.com\/og-image\.png/);
});
