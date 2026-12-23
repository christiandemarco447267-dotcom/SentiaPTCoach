"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Bot, Cpu, History, MessageCircle, Send, Sparkles, Trash2 } from "lucide-react";
import { aiCoachConfigured, askAiCoach, CoachFallback } from "@/lib/ai-coach";
import { track } from "@/lib/analytics";
import { COACH_DISCLAIMER, ruleBasedAnswer, SUGGESTED_QUESTIONS, type CoachReply } from "@/lib/coach";
import {
  browserHistoryStorage,
  clearCoachHistory,
  loadCoachHistory,
  nextMessageId,
  saveCoachHistory,
  type StoredMessage,
} from "@/lib/coach-history";
import { buildCoachContext } from "@/lib/coach-context";
import { followUpChips } from "@/lib/coach-followups";
import { SafeMarkdown } from "./safe-markdown";
import { requestAccountSave, useApp } from "@/lib/store";
import { Loading, Panel, PageHeader } from "./ui";
import { fetchCoachUsage } from "@/lib/billing-client";
import { usePlan } from "@/lib/use-plan";
import { PlanPill, UpgradeCard } from "./plan-gate";
import { LIMITS } from "@/lib/validation";

type Mode = "ai" | "builtin";
type Message = {
  id: number;
  role: "user" | "coach";
  text: string;
  reply?: CoachReply;
  /** Which coach answered (shown on every coach message). */
  mode?: Mode;
  /** Why the built-in coach answered a typed question instead of the AI. */
  note?: string;
  streaming?: boolean;
};

const WELCOME: Message = {
  id: 0,
  role: "coach",
  text: "Hi, I'm Sentia. Ask me about your paper portfolio — concentration, cash, winners and losers, theses, biases or your Discipline Score.",
};

function restore(stored: StoredMessage[]): Message[] {
  // Stored replies were validated on load (text caps, in-app links only).
  return [WELCOME, ...stored.map((m) => ({ ...m, reply: m.reply as CoachReply | undefined }))];
}

export function CoachView() {
  const { ready, state, summary, storageScope } = useApp();
  if (!ready || !state || !summary) return <Loading />;
  // Keyed by scope: switching accounts (or guest <-> signed in) loads that account's own history.
  return <CoachChat key={storageScope} scope={storageScope} />;
}

function CoachChat({ scope }: { scope: string }) {
  const { state, summary, quotes } = useApp();
  const aiEnabled = aiCoachConfigured();
  // Rendered only on the client after the store is ready, so reading localStorage here can't cause a hydration mismatch.
  const [initial] = useState(() => loadCoachHistory(browserHistoryStorage(), scope));
  const [messages, setMessages] = useState<Message[]>(() => restore(initial));
  const [restoredCount, setRestoredCount] = useState(initial.length);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const seq = useRef(nextMessageId(initial));
  const { plan, signedIn } = usePlan();
  // Today's AI allowance as the server counts it (Free: 5 a day; Base/Elite: unlimited).
  const [usage, setUsage] = useState<{ used: number; limit: number } | null>(null);
  const [limitHit, setLimitHit] = useState(false);

  useEffect(() => {
    if (!aiEnabled) return;
    let alive = true;
    void fetchCoachUsage().then((u) => {
      if (alive && u) setUsage({ used: u.used, limit: u.limit });
    });
    return () => {
      alive = false;
    };
  }, [aiEnabled, plan, signedIn]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  // Persist after every change. Answers still streaming are skipped and saved once they finish.
  const firstSave = useRef(true);
  useEffect(() => {
    const saved = saveCoachHistory(browserHistoryStorage(), scope, messages);
    // Signed-in Sentia accounts also save the conversation with the account's progress
    // (not on the first run, which only re-saves what was just restored).
    if (saved && !firstSave.current) requestAccountSave();
    firstSave.current = false;
  }, [messages, scope]);

  if (!state || !summary) return <Loading />;

  const clearChat = () => {
    if (busy) return;
    if (typeof window !== "undefined" && !window.confirm("Clear your conversation with Sentia on this device?")) return;
    clearCoachHistory(browserHistoryStorage(), scope);
    requestAccountSave();
    seq.current = 1;
    setRestoredCount(0);
    setMessages([WELCOME]);
  };

  const builtIn = (q: string, note?: string): Message => {
    const reply = ruleBasedAnswer(q, { state, summary });
    return { id: seq.current++, role: "coach", text: reply.text, reply, mode: "builtin", note };
  };

  /** Chips always use the instant built-in coach; typed questions use the AI coach when available. */
  const ask = async (question: string, via: "chip" | "typed" = "typed", display?: string) => {
    const q = question.trim();
    if (!q || busy) return;
    if (!display) setInput("");
    track("coach_asked");
    const shown = (display ?? q).slice(0, 300);
    const userMsg: Message = { id: seq.current++, role: "user", text: shown };
    setMessages((m) => [...m, userMsg]);

    if (via === "chip" || !aiEnabled) {
      setMessages((m) => [...m, builtIn(display ?? q)]);
      return;
    }

    setBusy(true);
    const id = seq.current++;
    setMessages((m) => [...m, { id, role: "coach", text: "", mode: "ai", streaming: true }]);
    try {
      const context = buildCoachContext({ state, summary, quotes });
      const text = await askAiCoach(
        q,
        context,
        (soFar) => setMessages((m) => m.map((msg) => (msg.id === id ? { ...msg, text: soFar } : msg))),
        { onUsage: (u) => setUsage({ used: u.used, limit: u.limit }) },
      );
      setMessages((m) => m.map((msg) => (msg.id === id ? { ...msg, text, streaming: false } : msg)));
    } catch (error) {
      if (error instanceof CoachFallback && error.reason === "plan-limit") setLimitHit(true);
      const why = error instanceof CoachFallback ? error.message : "The AI coach is unavailable.";
      const fallback = builtIn(display ?? q, `${why} Answered by the built-in coach instead.`);
      setMessages((m) => m.map((msg) => (msg.id === id ? { ...fallback, id } : msg)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack gap-lg animate-in">
      <PageHeader
        title="Ask Sentia"
        subtitle={
          aiEnabled
            ? "A coach that answers from your own paper account. Typed questions go to the AI coach; the quick chips answer instantly on this device."
            : "A coach that answers from your own paper account. Runs entirely on this device."
        }
      />

      <Panel strong className="stack gap-md fold-split fold-content-a coach-split">
        <div className="row between wrap gap-sm">
          <strong className="row gap-sm">
            <MessageCircle size={18} /> Coach
          </strong>
          <div className="row gap-sm wrap">
          <span className="pill pill-compact" title={aiEnabled ? "Typed questions: AI coach. Chips and fallback: built-in coach." : "The AI coach isn't set up on this build."}>
            <Sparkles size={13} /> {aiEnabled ? "AI coach + built-in" : "Built-in coach · offline"}
          </span>
          {messages.length > 1 ? (
            <button type="button" className="btn btn-sm" onClick={clearChat} disabled={busy} aria-label="Clear chat history">
              <Trash2 size={14} /> Clear chat
            </button>
          ) : null}
          </div>
        </div>
        {aiEnabled ? (
          <div className="coach-allowance small muted" aria-live="polite">
            {plan === "free" ? (
              <>
                <span>
                  AI chats today: <strong>{usage ? Math.min(usage.used, usage.limit) : 0}</strong> of {usage?.limit ?? 5}
                </span>
                <span className="meter" aria-hidden="true">
                  <span style={{ width: `${usage ? Math.min(100, (usage.used / Math.max(1, usage.limit)) * 100) : 0}%` }} />
                </span>
                <Link href="/pricing?feature=coachUnlimited" className="text-link">
                  Unlimited with Base
                </Link>
              </>
            ) : (
              <>
                <PlanPill plan={plan} /> <span>{plan === "elite" ? "Unlimited chats with the smarter coach and longer answers." : "Unlimited AI coach chats."}</span>
              </>
            )}
          </div>
        ) : null}
        {restoredCount > 0 ? (
          <p className="small dim row gap-sm" role="status">
            <History size={13} /> Picked up where you left off. Your chat is saved on this device only.
          </p>
        ) : null}
        <div className="chat-log fold-pane-a" ref={logRef} aria-live="polite">
          {messages.map((m, idx) => (
            <div key={m.id} className={`bubble ${m.role === "user" ? "bubble-user" : "bubble-coach"}`} aria-busy={m.streaming || undefined}>
              {m.mode ? (
                <span className={`coach-mode coach-mode-${m.mode}`}>
                  {m.mode === "ai" ? <Bot size={12} /> : <Cpu size={12} />} {m.mode === "ai" ? "AI coach" : "Built-in coach"}
                </span>
              ) : null}
              {m.text ? <SafeMarkdown text={m.text} className="coach-text" /> : <span className="coach-text">{m.streaming ? "Thinking…" : ""}</span>}
              {m.note ? <span className="small dim coach-note">{m.note}</span> : null}
              {m.reply?.bullets?.length ? (
                <ul className="small">
                  {m.reply.bullets.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              ) : null}
              {m.reply?.links?.length ? (
                <div className="row wrap gap-sm" style={{ marginTop: 10 }}>
                  {m.reply.links.map((l) => (
                    <Link key={l.href} href={l.href} className="btn btn-sm">
                      {l.label}
                    </Link>
                  ))}
                </div>
              ) : null}
              {m.role === "coach" && m.id !== 0 && !m.streaming && m.text && idx === messages.length - 1 ? (
                <div className="row wrap gap-sm coach-followups" aria-label="Follow-up questions">
                  {followUpChips(m.text).map((f) => (
                    <button key={f.label} type="button" className="chip" onClick={() => void ask(f.question, "typed", f.label)} disabled={busy}>
                      {f.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </div>
        <div className="stack gap-md fold-pane-b">
        <div className="row wrap gap-sm" aria-label="Suggested questions">
          {SUGGESTED_QUESTIONS.map((q) => (
            <button key={q} type="button" className="chip" onClick={() => void ask(q, "chip")} disabled={busy}>
              {q}
            </button>
          ))}
        </div>
        <form
          className="row gap-sm"
          onSubmit={(e) => {
            e.preventDefault();
            void ask(input);
          }}
        >
          <input
            className="input grow"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about your portfolio…"
            maxLength={LIMITS.coachQuestionMax}
            aria-label="Your question"
          />
          <button type="submit" className="btn btn-primary" disabled={busy || !input.trim()} aria-label="Send">
            <Send size={16} />
          </button>
        </form>
        {limitHit && plan === "free" ? <UpgradeCard feature="coachUnlimited" title="You've used today's free AI chats" compact /> : null}
        </div>
      </Panel>

      <p className="disclaimer">
        {COACH_DISCLAIMER}{" "}
        {aiEnabled
          ? "Built-in answers come from simple rules applied to your data. AI answers are generated by a language model from a short summary of your paper account (holdings, recent trades, scores and theses — never your name or email) and can be wrong; check them against your own numbers."
          : "Answers come from simple rules applied to your simulated data."}
      </p>
    </div>
  );
}
