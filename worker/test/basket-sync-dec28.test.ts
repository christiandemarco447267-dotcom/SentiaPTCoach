/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
// Dec 28, 2026 (evening): the order basket and saved baskets ride with the account save (extras.basket).
// The Worker checks them (bad lines dropped, caps, size cap) and keeps the newest basket.
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { resetAccountLimiters } from "../src/accounts";
import { keepNewerBasket, validatePayload } from "../src/account-state";
import { cleanBasketDoc, cleanBasketName, newerBasketDoc } from "../src/basket-doc";
import { BASKET_MAX_BYTES, LIMITS } from "../src/limits";
import { ctx, FakeKV, makeEnv, PAGES, RESEND_KEY, resendMock } from "./helpers";

const NOW = Date.UTC(2026, 11, 28, 23, 0, 0);
const AT = "Mon 2026-12-28 6:00 PM EST (UTC-05:00)";
let mail = resendMock();

function req(path: string, init: { body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.40", Origin: PAGES };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  return new Request(`https://api.test${path}`, { method: init.body === undefined ? "GET" : "POST", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}
async function call(env: ReturnType<typeof makeEnv>, path: string, init: Parameters<typeof req>[1] = {}) {
  const res = await handle(req(path, init), env, ctx, mail.f, NOW);
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Record<string, any> };
}

const line = (p: Record<string, unknown> = {}) => ({ id: `l${Math.random().toString(36).slice(2, 8)}`, symbol: "GOOGL", side: "buy", kind: "market", shares: 5, addedAt: AT, ...p });
const basket = (updatedAt: number, lines: unknown[] = [line()], saved: unknown[] = []) => ({ v: 2, updatedAt, lines, saved });
const payload = (extras?: Record<string, unknown>, cash = 1000) => ({
  schemaVersion: 3,
  updatedAt: AT,
  state: { version: 3, updatedAt: AT, createdAt: AT, cash },
  ...(extras ? { extras } : {}),
});

describe("basket record checks (shared with the app)", () => {
  it("drops bad lines one by one and caps lines, saved baskets and names", () => {
    const lines = [
      line({ symbol: "bad sym!" }),
      line({ side: "hold" }),
      line({ kind: "limit" }), // limit needs a price
      line({ shares: 0 }),
      line({ shares: LIMITS.maxShares + 1 }),
      line({ price: LIMITS.maxPrice * 2, kind: "stop" }),
      line({ symbol: " msft ", side: "sell", plan: { why: "w", exit: "e", risk: 1 } }),
      ...Array.from({ length: 15 }, () => line()),
    ];
    const doc = cleanBasketDoc(basket(5, lines))!;
    expect(doc.lines).toHaveLength(LIMITS.basketMaxLines);
    expect(doc.lines[0]).toMatchObject({ symbol: "MSFT", side: "sell" });
    expect(doc.lines[0]!.plan).toBeUndefined(); // plans only ride on buys
    const saved = Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, name: `Basket ${i}`, savedAt: AT, lines: [line()] }));
    saved.push({ id: "dup", name: "basket 0", savedAt: AT, lines: [line()] }, { id: "empty", name: "No lines", savedAt: AT, lines: [] });
    const withSaved = cleanBasketDoc(basket(5, [], saved))!;
    expect(withSaved.saved.map((s) => s.name)).toEqual(["Basket 0", "Basket 1", "Basket 2", "Basket 3", "Basket 4"]);
    expect(cleanBasketName("  Weekly\n\ttech  ".padEnd(80, "x"))).toHaveLength(LIMITS.basketNameMax);
    expect(cleanBasketName("  Weekly \u0000 tech ")).toBe("Weekly tech");
  });

  it("reads the first version's plain array; refuses junk and anything over the size cap", () => {
    expect(cleanBasketDoc([line({ symbol: "AAPL" })])).toMatchObject({ v: 2, updatedAt: 0, lines: [{ symbol: "AAPL" }], saved: [] });
    expect(cleanBasketDoc("nope")).toBeNull();
    expect(cleanBasketDoc(null)).toBeNull();
    const fat = (n: number) => ({ id: `s${n}`, name: `B${n}`, savedAt: AT, lines: Array.from({ length: 10 }, () => line({ plan: { why: "w".repeat(300), exit: "e".repeat(300), risk: 5 } })) });
    const big = basket(1, Array.from({ length: 10 }, () => line({ plan: { why: "w".repeat(300), exit: "e".repeat(300), risk: 5 } })), [fat(1), fat(2), fat(3), fat(4), fat(5)]);
    // The caps keep a full record under the byte cap, so the byte cap only catches oversized fields.
    expect(cleanBasketDoc(big)).not.toBeNull();
    expect(JSON.stringify(cleanBasketDoc(big)).length).toBeLessThan(BASKET_MAX_BYTES);
    // Plans in 4-byte characters push a full record past the byte cap: not kept at all.
    const wide = () => line({ plan: { why: "\u{1F680}".repeat(300), exit: "\u{1F4C9}".repeat(300), risk: 5 } });
    const fatWide = (n: number) => ({ id: `s${n}`, name: `B${n}`, savedAt: AT, lines: Array.from({ length: 10 }, wide) });
    expect(cleanBasketDoc(basket(1, Array.from({ length: 10 }, wide), [fatWide(1), fatWide(2), fatWide(3), fatWide(4), fatWide(5)]))).toBeNull();
  });

  it("validatePayload cleans extras.basket and leaves the rest of the save alone", () => {
    const p = validatePayload(payload({ coachHistory: { v: 1 }, basket: basket(9, [line({ symbol: "!!" }), line({ symbol: "nvda" })]) }))!;
    expect(p.extras!.coachHistory).toEqual({ v: 1 });
    expect((p.extras!.basket as any).lines).toEqual([expect.objectContaining({ symbol: "NVDA" })]);
    const junk = validatePayload(payload({ coachHistory: { v: 1 }, basket: "junk" }))!;
    expect(junk.extras).toEqual({ coachHistory: { v: 1 } });
    expect(validatePayload(payload({ basket: 42 }))!.extras).toBeUndefined();
  });

  it("newest updatedAt wins; a tie keeps the copy already held; a save without a basket keeps the account's", () => {
    const a = { updatedAt: 5 };
    const b = { updatedAt: 6 };
    expect(newerBasketDoc(a, b)).toBe(b);
    expect(newerBasketDoc(b, a)).toBe(b);
    expect(newerBasketDoc(a, { updatedAt: 5 })).toBe(a);
    const held = validatePayload(payload({ basket: basket(100) }))!;
    const older = validatePayload(payload({ basket: basket(50, [line({ symbol: "MSFT" })]) }))!;
    const kept = keepNewerBasket(older, held);
    expect((kept.payload.extras!.basket as any).updatedAt).toBe(100);
    expect(kept.kept?.updatedAt).toBe(100);
    const none = keepNewerBasket(validatePayload(payload())!, held);
    expect((none.payload.extras!.basket as any).updatedAt).toBe(100);
    expect(none.kept).toBeNull();
    const newer = validatePayload(payload({ basket: basket(200, []) }))!;
    expect(keepNewerBasket(newer, held)).toEqual({ payload: newer, kept: null });
  });
});

describe("POST /account/state with a basket", () => {
  let env: ReturnType<typeof makeEnv>;
  let token: string;
  beforeEach(async () => {
    resetAccountLimiters();
    mail = resendMock();
    env = makeEnv({ RESEND_API_KEY: RESEND_KEY }, new FakeKV());
    const up = await call(env, "/auth/signup", { body: { email: "b@example.com", password: "a long passphrase" } });
    expect(up.status).toBe(201);
    token = (await call(env, "/auth/verify", { body: { email: "b@example.com", code: mail.codeOf() } })).body.token;
  });

  it("stores it, returns it to another device, keeps the newer one, and survives section patches", async () => {
    const first = await call(env, "/account/state", { token, body: { payload: payload({ basket: basket(100, [line({ symbol: "GOOGL" }), line({ symbol: "MSFT", shares: 10 })], [{ id: "s1", name: "Weekly tech", savedAt: AT, lines: [line({ symbol: "AAPL" })] }]) }), baseRevision: 0 } });
    expect(first.status).toBe(200);
    expect(first.body.basket).toBeUndefined();
    const other = await call(env, "/account/state", { token });
    expect(other.body.payload.extras.basket.lines.map((l: any) => l.symbol)).toEqual(["GOOGL", "MSFT"]);
    expect(other.body.payload.extras.basket.saved[0].name).toBe("Weekly tech");

    // A device holding an older basket saves: its portfolio change lands, the account's newer basket stays and is sent back.
    const stale = await call(env, "/account/state", { token, body: { payload: payload({ basket: basket(90, []) }, 900), baseRevision: first.body.revision } });
    expect(stale.status).toBe(200);
    expect(stale.body.basket.updatedAt).toBe(100);
    let got = await call(env, "/account/state", { token });
    expect(got.body.payload.state.cash).toBe(900);
    expect(got.body.payload.extras.basket.updatedAt).toBe(100);

    // An older app that sends no basket doesn't wipe it.
    const legacy = await call(env, "/account/state", { token, body: { payload: payload(undefined, 800), baseRevision: stale.body.revision } });
    expect(legacy.status).toBe(200);
    got = await call(env, "/account/state", { token });
    expect(got.body.payload.extras.basket.lines).toHaveLength(2);

    // Cleared on placement (newer, empty) wins.
    const cleared = await call(env, "/account/state", { token, body: { payload: payload({ basket: basket(300, [], got.body.payload.extras.basket.saved) }, 800), baseRevision: legacy.body.revision } });
    expect(cleared.body.basket).toBeUndefined();
    got = await call(env, "/account/state", { token });
    expect(got.body.payload.extras.basket).toMatchObject({ updatedAt: 300, lines: [] });
    expect(got.body.payload.extras.basket.saved).toHaveLength(1);

    // Section patch with an older basket in extras: same rule.
    const state = got.body.payload.state;
    const patched = await call(env, "/account/state", {
      token,
      body: { patch: { set: { cash: 700 }, unset: [], extras: { basket: basket(250, [line({ symbol: "TSLA" })]) }, length: JSON.stringify({ ...state, cash: 700 }).length }, baseRevision: cleared.body.revision },
    });
    expect(patched.status).toBe(200);
    expect(patched.body.patched).toBe(true);
    expect(patched.body.basket.updatedAt).toBe(300);
    got = await call(env, "/account/state", { token });
    expect(got.body.payload.state.cash).toBe(700);
    expect(got.body.payload.extras.basket.updatedAt).toBe(300);
  });

  it("drops invalid lines and an unreadable basket without failing the save", async () => {
    const bad = await call(env, "/account/state", { token, body: { payload: payload({ basket: basket(5, [line({ symbol: "<script>" }), line({ symbol: "AMZN", shares: -1 }), line({ symbol: "AMZN" })]) }), baseRevision: 0 } });
    expect(bad.status).toBe(200);
    let got = await call(env, "/account/state", { token });
    expect(got.body.payload.extras.basket.lines.map((l: any) => l.symbol)).toEqual(["AMZN"]);
    const junk = await call(env, "/account/state", { token, body: { payload: payload({ basket: { lines: "x".repeat(BASKET_MAX_BYTES + 10), updatedAt: 99 } }), baseRevision: bad.body.revision } });
    expect(junk.status).toBe(200);
    got = await call(env, "/account/state", { token });
    // {lines: "<string>"} reads as an empty basket stamped 99, newer than 5: an empty basket.
    expect(got.body.payload.extras.basket).toMatchObject({ updatedAt: 99, lines: [] });
  });
});
