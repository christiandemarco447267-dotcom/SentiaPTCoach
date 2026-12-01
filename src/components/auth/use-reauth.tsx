"use client";

import dynamic from "next/dynamic";
import { useCallback, useState } from "react";
import { errorCode, isRecentAuth } from "@/lib/auth-helpers";

// The dialog and the Firebase SDK load only when a sensitive action actually needs them, so pages
// that merely offer such an action (Settings) don't pull Firebase into every prefetch.
const ReauthDialog = dynamic(() => import("./reauth").then((m) => m.ReauthDialog), { ssr: false });

/**
 * Gate for sensitive actions (change password, reset the cloud workspace,
 * change two-step settings). If the user signed in more than a few minutes ago
 * they must re-confirm: with their password (+ SMS code if enrolled) or with a
 * one-time link sent to their verified email.
 */
export function useReauth(returnPath = "/app/settings") {
  const [pending, setPending] = useState<{ action: () => Promise<void> } | null>(null);

  const run = useCallback(async (action: () => Promise<void>) => {
    const { firebaseAuth } = await import("@/lib/firebase");
    const user = firebaseAuth().currentUser;
    if (!user) return;
    const token = await user.getIdTokenResult();
    if (isRecentAuth(token.authTime)) {
      try {
        await action();
        return;
      } catch (e) {
        if (errorCode(e) !== "auth/requires-recent-login") throw e;
      }
    }
    setPending({ action });
  }, []);

  const dialog = pending ? (
    <ReauthDialog
      returnPath={returnPath}
      onCancel={() => setPending(null)}
      onConfirmed={async () => {
        const { action } = pending;
        setPending(null);
        await action();
      }}
    />
  ) : null;

  return { run, dialog };
}
