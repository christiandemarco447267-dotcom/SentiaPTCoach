// Dec 23, 2026 assessment fixes on the server side: background alert coverage (F17, F56),
// one bad ticker no longer fails a whole quote request (F13), market holidays (F37).
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { MARKET_HOLIDAYS, sessionFromClock } from "../src/market-calendar";
import { b64urlEncode, CRON_INTERVAL_MS, cronSymbolWindow, MAX_ALERTS, runAlertCron, validateSubscribe, type PushRecord } from "../src/push";
import { clearQuoteCache, clockMarketState, parseSymbols } from "../src/quote";
import { ctx, FakeKV, makeEnv, mockFetch, PAGES } from "./helpers";

const syms = (n: number) => Array.from({ length: n }, (_, i) => `S${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`);

describe("F17: background checks cover every symbol", () => {
  it("101 symbols: the 101st is priced within two runs (it used to be missed every run)", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ VAPID_PUBLIC_KEY: "x", VAPID_PRIVATE_KEY: "y", VAPID_SUBJECT: "mailto:a@b.c" }, kv);
    const all = syms(101);
    for (const [i, symbol] of all.entries()) {
      const rec: PushRecord = {
        sub: { endpoint: `https://fcm.googleapis.com/fcm/send/${i}`, keys: { p256dh: "k", auth: "a" } },
        alerts: [{ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, symbol, direction: "above", price: 1e6 }],
        updatedAt: new Date().toISOString(),
      };
      await kv.put(`push:${i}`, JSON.stringify(rec));
    }
    const asked = new Set<string>();
    const quote = async (symbols: string[]) => {
      for (const s of symbols) asked.add(s);
      return new Map<string, number>();
    };
    const t0 = Date.UTC(2026, 11, 22, 15, 0, 0);
    await runAlertCron(env, quote, mockFetch([]).f, t0);
    expect(asked.size).toBe(100);
    await runAlertCron(env, quote, mockFetch([]).f, t0 + CRON_INTERVAL_MS);
    expect(asked.size).toBe(101);
  });

  it("the window moves forward each run and wraps around", () => {
    const all = syms(250);
    const seen = new Set<string>();
    for (let run = 0; run < 3; run += 1) for (const s of cronSymbolWindow(all, run * CRON_INTERVAL_MS)) seen.add(s);
    expect(seen.size).toBe(250);
    expect(cronSymbolWindow(syms(5), 0)).toHaveLength(5);
  });
});

describe("F56: the server keeps every active alert (up to the app's 100)", () => {
  it("51 alerts in, 51 stored; 100 is the cap", async () => {
    const kp = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
    const pub = new Uint8Array((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer);
    const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: b64urlEncode(pub), auth: b64urlEncode(crypto.getRandomValues(new Uint8Array(16))) } };
    const alerts = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `11111111-2222-4333-8444-${String(i).padStart(12, "0")}`, symbol: "AAPL", direction: "above", price: 100 + i }));
    const r51 = validateSubscribe({ subscription: sub, alerts: alerts(51) });
    expect(r51.ok && r51.alerts.length).toBe(51);
    const r120 = validateSubscribe({ subscription: sub, alerts: alerts(120) });
    expect(r120.ok && r120.alerts.length).toBe(MAX_ALERTS);
    expect(MAX_ALERTS).toBe(100);
  });
});

describe("F13: one unsupported ticker doesn't fail the others", () => {
  beforeEach(() => clearQuoteCache());

  it("parseSymbols keeps the valid ones and lists the invalid ones", () => {
    expect(parseSymbols("AAPL,ABCDEFG,msft", {})).toEqual({ symbols: ["AAPL", "MSFT"], invalid: ["ABCDEFG"] });
    expect("error" in parseSymbols("ABCDEFG", {})).toBe(true);
  });

  it("/quote prices the valid tickers and reports the bad one per symbol", async () => {
    const t = Math.floor(Date.now() / 1000);
    const { f } = mockFetch([
      [
        "query1.finance.yahoo.com",
        () => new Response(JSON.stringify({ chart: { result: [{ meta: { regularMarketPrice: 101, previousClose: 100, regularMarketTime: t } }] } }), { status: 200 }),
      ],
    ]);
    const res = await handle(new Request("https://api.test/quote?symbols=AAPL,ABCDEFG", { headers: { Origin: PAGES } }), makeEnv(), ctx, f);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { quotes: { symbol: string }[]; errors: { symbol: string }[] };
    expect(body.quotes.map((q) => q.symbol)).toEqual(["AAPL"]);
    expect(body.errors.map((e) => e.symbol)).toContain("ABCDEFG");
  });
});

describe("F37: holidays and early closes without the market-status service", () => {
  it("knows Christmas, the 1 PM close on Christmas Eve and Good Friday", () => {
    expect(clockMarketState(new Date("2026-12-25T17:00:00Z"))).toBe("closed");
    expect(clockMarketState(new Date("2026-12-24T17:00:00Z"))).toBe("open");
    expect(clockMarketState(new Date("2026-12-24T18:30:00Z"))).toBe("post");
    expect(clockMarketState(new Date("2026-12-23T19:00:00Z"))).toBe("open");
    expect(sessionFromClock(new Date("2027-03-26T15:00:00Z"))).toBe("closed");
    expect(MARKET_HOLIDAYS.size).toBeGreaterThan(25);
  });

  it("the app and the worker use the same calendar file", () => {
    const here = readFileSync(path.resolve(__dirname, "..", "src", "market-calendar.ts"), "utf8");
    const app = readFileSync(path.resolve(__dirname, "..", "..", "src", "lib", "market-calendar.ts"), "utf8");
    expect(app).toBe(here);
  });
});
