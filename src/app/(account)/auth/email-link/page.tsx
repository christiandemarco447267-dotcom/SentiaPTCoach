import type { Metadata } from "next";
import { NotConfigured } from "@/components/auth/auth-card";

// Old email sign-in links (from the retired Firebase accounts) land here. Sentia accounts don't use
// email links, so this page points people to the normal sign-in instead of a 404.
export const metadata: Metadata = {
  title: "Signing in",
  description: "Completing email link sign-in.",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <NotConfigured />;
}
