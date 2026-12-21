"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Copy, Gift, Share2 } from "lucide-react";
import { usePlan } from "@/lib/use-plan";
import { claimPendingReferral, dollars, fetchReferral, shareText, type ReferralSummary } from "@/lib/referrals";
import { Panel } from "./ui";

/**
 * Settings → Invite friends: the account's share link + code (iPhone: the native share sheet), and what
 * it has earned. Not shown in the App Store / Google Play builds (no web purchase offers in store apps).
 */
export function ReferralPanel() {
  const { signedIn, purchasable } = usePlan();
  const [data, setData] = useState<ReferralSummary | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [copied, setCopied] = useState<"" | "code" | "link">("");
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!signedIn || !purchasable) return;
    let alive = true;
    void (async () => {
      // A code saved from an invite link before signing in: attach it now.
      const claimed = await claimPendingReferral();
      if (alive && claimed && !claimed.ok && claimed.reason !== "already-referred") setNote(claimed.message);
      const summary = await fetchReferral();
      if (!alive) return;
      setData(summary);
      setLoaded(true);
    })();
    return () => {
      alive = false;
    };
  }, [signedIn, purchasable]);

  if (!purchasable) return null;

  const copy = (what: "code" | "link", text: string) => {
    // Clipboard can be denied (permissions / insecure context); the code stays visible.
    void navigator.clipboard?.writeText(text).then(() => setCopied(what), () => undefined);
  };

  const share = async (d: ReferralSummary) => {
    const text = shareText(d);
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: "Join me on Sentia", text, url: d.url });
        return;
      }
      await navigator.clipboard.writeText(`${text} ${d.url}`);
      setCopied("link");
    } catch {
      // Share sheet dismissed: nothing to do.
    }
  };

  return (
    <Panel className="stack gap-md" >
      <span id="invite" className="row gap-sm" style={{ scrollMarginTop: 80 }}>
        <Gift size={18} aria-hidden="true" /> <strong>Invite friends</strong>
      </span>
      {!signedIn ? (
        <span className="small muted">
          <Link href="/signin?next=/app/settings">Sign in</Link> to get your invite link: friends get $5 off their first Elite month, and you get $5 off your next bill.
        </span>
      ) : !loaded ? (
        <span className="small muted">Loading your invite…</span>
      ) : !data ? (
        <span className="small muted">Couldn&apos;t load your invite right now. Try again in a moment.</span>
      ) : !data.active ? (
        <span className="small muted" data-testid="referral-soon">Invites are coming soon: friends will get $5 off their first Elite month, and you&apos;ll get $5 off your next bill.</span>
      ) : (
        <>
          <span className="small muted">
            Friends get <strong>{dollars(data.friendDiscountCents)} off their first Elite month</strong> ($14.99 → $9.99). When their first payment goes through, you get{" "}
            <strong>{dollars(data.rewardCents)} off your next bill</strong>.
          </span>
          <div className="referral-share stack gap-sm" data-testid="referral-share">
            <div className="row gap-sm wrap">
              <button type="button" className="btn btn-primary" onClick={() => void share(data)} data-testid="referral-share-btn">
                <Share2 size={16} aria-hidden="true" /> Share invite link
              </button>
              <button type="button" className="btn" onClick={() => copy("code", data.code)} title="Copy invite code" aria-label={`Copy invite code ${data.code}`}>
                <Copy size={14} aria-hidden="true" /> {copied === "code" ? "Copied" : data.code}
              </button>
            </div>
            <span className="small dim" style={{ overflowWrap: "anywhere" }}>
              {copied === "link" ? "Link copied: " : ""}
              {data.url}
            </span>
          </div>
          <span className="small muted" data-testid="referral-stats">
            {data.invited === 0 && data.earned === 0
              ? "No friends have joined with your link yet."
              : `${data.invited} joined with your link · ${data.earned} reward${data.earned === 1 ? "" : "s"} earned` +
                (data.onNextBill ? ` · $5 off your next bill` : "") +
                (data.waiting ? ` · ${data.waiting} waiting (${data.onNextBill ? "one is added after each bill" : "added when you're on a paid plan"})` : "")}
          </span>
          {data.referredBy?.discountAvailable ? (
            <span className="form-ok small" role="status">
              A friend&apos;s invite is on your account: {dollars(data.friendDiscountCents)} off your first Elite month. <Link href="/pricing?plan=elite">See Elite</Link>
            </span>
          ) : null}
          <span className="small dim">
            Up to {data.cap} rewards a year · new subscribers only · <Link href="/subscriptions#referrals">Invite terms</Link>
          </span>
        </>
      )}
      {note ? (
        <span className="small muted" role="status">
          {note}
        </span>
      ) : null}
    </Panel>
  );
}
