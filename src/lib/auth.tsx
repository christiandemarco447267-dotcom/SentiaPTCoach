"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { ACCOUNT_PROVIDER, type AccountProvider } from "./account-provider";
import {
  endSentiaSession,
  getServerSessionSnapshot,
  getSessionSnapshot,
  startSentiaSession,
  subscribeSession,
  type PublicAccount,
} from "./sentia-accounts";
import { forgetAccountOnDevice } from "./account-sync";

import { deactivateStore, flushCloudSave } from "./store";

// ---- Guest (demo) mode flag ------------------------------------------------
// Guests use the local-only workspace; the choice is remembered on this device.

const GUEST_KEY = "sentia.guest";
const guestListeners = new Set<() => void>();

function readGuest(): boolean {
  try {
    return localStorage.getItem(GUEST_KEY) === "1";
  } catch {
    return false;
  }
}

function writeGuest(value: boolean) {
  try {
    if (value) localStorage.setItem(GUEST_KEY, "1");
    else localStorage.removeItem(GUEST_KEY);
  } catch {
    // ignore
  }
  for (const l of guestListeners) l();
}

function subscribeGuest(listener: () => void) {
  guestListeners.add(listener);
  const onStorage = (e: StorageEvent) => e.key === GUEST_KEY && listener();
  window.addEventListener("storage", onStorage);
  return () => {
    guestListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

// ---- Auth context -----------------------------------------------------------

export type AuthApi = {
  /** Which accounts this build offers: Sentia (the Worker) or none (guest-only). */
  provider: AccountProvider;
  /** True when this build offers accounts. False = guest-only. */
  configured: boolean;
  loading: boolean;
  /** The signed-in Sentia account (provider "sentia" only). */
  account: PublicAccount | null;
  signedIn: boolean;
  guest: boolean;
  continueAsGuest: () => void;
  leaveGuest: () => void;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthApi | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const guest = useSyncExternalStore(subscribeGuest, readGuest, () => false);
  const sentia = useSyncExternalStore(subscribeSession, getSessionSnapshot, getServerSessionSnapshot);
  const isSentia = ACCOUNT_PROVIDER === "sentia";

  useEffect(() => {
    if (isSentia) startSentiaSession();
  }, [isSentia]);

  // Signing in ends an earlier "use demo mode" choice, so a later sign-out asks to sign in again.
  const sentiaSignedIn = isSentia && Boolean(sentia.session);
  useEffect(() => {
    if (sentiaSignedIn && readGuest()) writeGuest(false);
  }, [sentiaSignedIn]);

  const signOut = useCallback(async () => {
    try {
      await Promise.race([flushCloudSave(), new Promise((resolve) => setTimeout(resolve, 5000))]);
    } catch {
      // Best effort: never block sign-out on a failed save.
    }
    if (ACCOUNT_PROVIDER === "sentia") {
      // Keep the cloud copy; take this account's data off the device (guest data stays).
      const uid = getSessionSnapshot().session?.account.id;
      deactivateStore();
      if (uid) {
        const safe = (get: () => Storage) => {
          try {
            return get();
          } catch {
            return null;
          }
        };
        forgetAccountOnDevice(uid, [safe(() => window.localStorage), safe(() => window.sessionStorage)]);
      }
      await endSentiaSession();
      return;
    }
    deactivateStore();
    writeGuest(false);
  }, []);

  const value = useMemo<AuthApi>(
    () => ({
      provider: ACCOUNT_PROVIDER,
      configured: ACCOUNT_PROVIDER !== "none",
      loading: isSentia ? sentia.status === "loading" : false,
      account: isSentia ? (sentia.session?.account ?? null) : null,
      signedIn: isSentia ? Boolean(sentia.session) : false,
      guest,
      continueAsGuest: () => writeGuest(true),
      leaveGuest: () => {
        deactivateStore();
        writeGuest(false);
      },
      signOut,
    }),
    [guest, signOut, sentia, isSentia],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthApi {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider.");
  return ctx;
}
