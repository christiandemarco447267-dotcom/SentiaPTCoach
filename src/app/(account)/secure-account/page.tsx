import type { Metadata } from "next";
import { SecureAccountEntry } from "@/components/auth/account-entry";

export const metadata: Metadata = {
  title: "Secure your account",
  description: "Sign your Sentia account out everywhere and choose a new password.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function Page() {
  return <SecureAccountEntry />;
}
