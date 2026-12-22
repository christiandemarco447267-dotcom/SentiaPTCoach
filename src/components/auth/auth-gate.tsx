"use client";

import Link from "next/link";
import { useDeferredValue } from "react";
import { Cloud, MonitorSmartphone } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { hasKnownAccount } from "@/lib/sentia-accounts";
import type { StorageMode } from "@/lib/store";
import { AuthCard } from "./auth-card";

/**
 * Decides where the paper account lives before the workspace mounts:
 * Sentia (Worker) accounts: signed in → the account's cloud save; otherwise this device.
 * Without accounts (NEXT_PUBLIC_SENTIA_ACCOUNTS=off) the app stays guest-only.
 */
export function AuthGate({ children }: { children: (mode: StorageMode | null) => React.ReactNode }) {
  const { configured, loading: checking, account, guest } = useAuth();
  // When the account check finishes, the workspace behind it is built in an interruptible
  // background render (the loading card stays up until it is ready) rather than one long task.
  const stillChecking = useDeferredValue(checking);
  const loading = checking || stillChecking;

  if (!configured) return <>{children({ kind: "guest" })}</>;
  // Sentia accounts are optional: the app opens straight into the on-device workspace, and a
  // signed-in account switches it to the account's auto-saved progress.
  // While the account check runs (the prerendered HTML, then the first moments after the
  // scripts load) the workspace frame and the page's own header are drawn with no storage
  // mode yet (null = nothing loads). The same tree then switches to the account or this
  // device, so the header already on screen stays put instead of being drawn again.
  if (loading) return <>{children(null)}</>;
  if (account) return <>{children({ kind: "cloud", uid: account.id, backend: "sentia" })}</>;
  // This device has used an account: ask to sign in rather than opening a blank demo that asks for
  // setup again and looks like the account's progress is gone. Demo mode stays one tap away.
  if (!guest && hasKnownAccount()) return <SignedOutScreen />;
  return <>{children({ kind: "guest" })}</>;
}

function SignedOutScreen() {
  const { continueAsGuest } = useAuth();
  return (
    <AuthCard title="Welcome back" subtitle="You're signed out on this device. Sign in to load your saved portfolio, trades and settings.">
      <div className="stack gap-sm">
        <Link href="/signin?next=/app" className="btn btn-primary">
          <Cloud size={16} /> Sign in
        </Link>
        <button type="button" className="btn" onClick={continueAsGuest}>
          <MonitorSmartphone size={16} /> Use demo mode instead
        </button>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Your account&apos;s progress is saved to your account, not this browser. Demo mode is separate and stays on this device only.
      </p>
    </AuthCard>
  );
}
