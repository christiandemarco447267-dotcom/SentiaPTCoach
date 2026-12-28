// Dec 28, 2026 (end-user pass): the sign-up funnel step counts Google/Apple accounts too, with a
// per-method split, and profile setup is split into "done" vs "skipped".
import { describe, expect, it } from "vitest";
import { tallyBatch } from "../src/events";
import { summarize, FUNNEL_STEPS, SIGNUP_METHOD_EVENTS } from "../src/usage";

describe("usage stats accuracy", () => {
  it("accepts sign-up method events and setup_skipped; drops a made-up method", () => {
    const t = tallyBatch({
      events: [
        { name: "funnel_signup" },
        { name: "signup_google" },
        { name: "funnel_signup" },
        { name: "signup_apple" },
        { name: "funnel_signup" },
        { name: "signup_email" },
        { name: "signup_passkey" },
        { name: "funnel_setup_done" },
        { name: "funnel_setup_skipped" },
        { name: "funnel_setup_skipped" },
      ],
    });
    expect(t?.events).toEqual({ funnel_signup: 3, signup_google: 1, signup_apple: 1, signup_email: 1, funnel_setup_done: 1, funnel_setup_skipped: 2 });
  });

  it("summary shows signup by method and setup done vs skipped as separate funnel rows", () => {
    expect([...FUNNEL_STEPS]).toEqual(["landing", "signup", "guest_start", "setup_done", "setup_skipped", "first_trade", "day7_return"]);
    expect([...SIGNUP_METHOD_EVENTS]).toEqual(["signup_email", "signup_google", "signup_apple"]);
    const s = summarize([
      { day: "2026-12-28", events: { funnel_signup: 3, signup_google: 2, signup_email: 1, funnel_setup_done: 1, funnel_setup_skipped: 2 }, pages: {} },
      { day: "2026-12-29", events: { funnel_signup: 1, signup_apple: 1 }, pages: {} },
    ]);
    expect(s.funnel.find((r) => r.step === "signup")?.devices).toBe(4);
    expect(s.funnel.find((r) => r.step === "setup_done")?.devices).toBe(1);
    expect(s.funnel.find((r) => r.step === "setup_skipped")?.devices).toBe(2);
    expect(s.signupMethods).toEqual({ email: 1, google: 2, apple: 1 });
    expect(s.otherEvents).toEqual({});
  });
});
