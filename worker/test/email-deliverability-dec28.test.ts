// Deliverability guards (Dec 28, 2026): every Sentia email has a plain-text part, a consistent
// "Sentia" From name, the right Reply-To and unsubscribe headers, and user-facing subjects
// without spammy all-caps prefixes. The first email a user gets asks them to add the sender.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_EMAIL_FROM,
  emailFrom,
  passwordResetEmail,
  SAFE_SENDER_LINE,
  sendEmail,
  TRANSACTIONAL_REPLY_TO,
  verificationEmail,
} from "../src/mailer";
import { buildRecap, RECAP_TEST_PREFIX, recapEmail, sendBatch } from "../src/recap";
import { renewalEmail } from "../src/renewal";
import { uptimeEmail } from "../src/uptime";
import { makeEnv, resendMock, RESEND_KEY } from "./helpers";

const NOW = Date.parse("2026-12-28T17:00:00Z");
const UNSUB = "https://api.sentiacoach.com/recap/unsubscribe?u=u_1&t=abc";

function recap() {
  const r = buildRecap({ cash: 1000, holdings: [], transactions: [], snapshots: [], updatedAt: new Date(NOW).toISOString() }, undefined, { name: "Ana", email: "a@x.com" }, NOW);
  return recapEmail("a@x.com", r, UNSUB);
}

const userFacing = () => [
  verificationEmail("a@x.com", "123456", "https://sentiacoach.com/verify?t=x", 30),
  passwordResetEmail("a@x.com", "654321", "https://sentiacoach.com/reset?t=x", 30),
  renewalEmail({ to: "a@x.com", plan: "base", amount: "$4.99", date: "January 10, 2027", link: "https://sentiacoach.com/app/settings/#plan" }),
  recap(),
];

describe("email deliverability", () => {
  it("every email has a real plain-text part alongside HTML", () => {
    const all = [...userFacing(), { to: "o@x.com", ...uptimeEmail("test", [], NOW) }];
    for (const e of all) {
      expect(e.html).toMatch(/<html/i);
      expect(e.text.trim().length).toBeGreaterThan(60);
      expect(e.text).not.toMatch(/<[a-z][^>]*>/i); // no HTML tags in the text part
    }
  });

  it("user-facing subjects have no all-caps or bracketed prefixes and no shouting", () => {
    for (const e of userFacing()) {
      expect(e.subject).not.toMatch(/^\s*\[/);
      expect(e.subject).not.toMatch(/\b[A-Z]{4,}\b/); // no SHOUTED words (codes are digits)
      expect(e.subject).not.toMatch(/!|\$\$|free!/i);
      expect(e.subject.length).toBeLessThanOrEqual(90);
    }
    // Internal alerts / owner tests may be loud on purpose.
    expect(uptimeEmail("test", [], NOW).subject.startsWith("SENTIA TEST")).toBe(true);
    expect(RECAP_TEST_PREFIX).toBe("SENTIA TEST: ");
  });

  it("the first email (verification) asks to add the sender to contacts; the reset email doesn't", () => {
    expect(SAFE_SENDER_LINE).toBe("Add no-reply@sentiacoach.com to your contacts so recaps don't land in spam.");
    const [verify, reset] = userFacing() as [ReturnType<typeof verificationEmail>, ReturnType<typeof passwordResetEmail>];
    expect(verify.text).toContain(SAFE_SENDER_LINE);
    expect(verify.html).toContain("Add no-reply@sentiacoach.com to your contacts so recaps don&#39;t land in spam.");
    expect(reset.text).not.toContain(SAFE_SENDER_LINE);
  });

  it("transactional mail goes out as Sentia with Reply-To the monitored inbox and no unsubscribe headers", async () => {
    const mail = resendMock();
    const env = makeEnv({ RESEND_API_KEY: RESEND_KEY });
    expect(await sendEmail(env, verificationEmail("a@x.com", "123456", "https://sentiacoach.com/verify?t=x", 30), mail.f)).toBe(true);
    const sent = mail.sent[0] as unknown as Record<string, unknown>;
    expect(sent.from).toBe("Sentia <no-reply@sentiacoach.com>");
    expect(sent.reply_to).toBe(TRANSACTIONAL_REPLY_TO);
    expect(TRANSACTIONAL_REPLY_TO).toBe("christian@sentiacoach.com");
    expect(typeof sent.text).toBe("string");
    expect(sent.headers).toBeUndefined();
  });

  it("recaps carry RFC 8058 one-click unsubscribe headers pointing at the signed unsubscribe path", async () => {
    const e = recap();
    expect(e.headers["List-Unsubscribe"]).toContain(`<${UNSUB}>`);
    expect(e.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const calls: string[] = [];
    const f = (async (_u: RequestInfo | URL, init?: RequestInit) => {
      calls.push(String(init?.body));
      return new Response(JSON.stringify({ data: [{ id: "e1" }] }), { status: 200 });
    }) as typeof fetch;
    expect(await sendBatch(makeEnv({ RESEND_API_KEY: RESEND_KEY }), [e], "idem", f)).toBe(1);
    const [body] = JSON.parse(calls[0] ?? "[]") as [Record<string, any>]; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(body.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(body.text.length).toBeGreaterThan(60);
    expect(body.from).toBe("Sentia <no-reply@sentiacoach.com>");
  });

  it("the From name is always Sentia, whatever EMAIL_FROM says", () => {
    expect(emailFrom(makeEnv({}))).toBe(DEFAULT_EMAIL_FROM);
    expect(emailFrom(makeEnv({ EMAIL_FROM: "Sentia <no-reply@sentiacoach.com>" }))).toBe("Sentia <no-reply@sentiacoach.com>");
    expect(emailFrom(makeEnv({ EMAIL_FROM: "no-reply@sentiacoach.com" }))).toBe("Sentia <no-reply@sentiacoach.com>");
    expect(emailFrom(makeEnv({ EMAIL_FROM: "SENTIA ALERTS <alerts@sentiacoach.com>" }))).toBe("Sentia <alerts@sentiacoach.com>");
    expect(emailFrom(makeEnv({ EMAIL_FROM: "garbage" }))).toBe(DEFAULT_EMAIL_FROM);
    expect(emailFrom(makeEnv({ EMAIL_FROM: "Name <no-reply@sentiacoach.com" }))).toBe(DEFAULT_EMAIL_FROM);
    expect(emailFrom(makeEnv({ EMAIL_FROM: "Name <>" }))).toBe(DEFAULT_EMAIL_FROM);
    expect(emailFrom(makeEnv({ EMAIL_FROM: "Name <bad address@x.com>" }))).toBe(DEFAULT_EMAIL_FROM);
    // Long hostile input finishes fast (no regex backtracking).
    const t0 = Date.now();
    expect(emailFrom(makeEnv({ EMAIL_FROM: "<".repeat(50000) + "a@b" + " ".repeat(50000) + "x" }))).toBe(DEFAULT_EMAIL_FROM);
    expect(Date.now() - t0).toBeLessThan(200);
  });
});
