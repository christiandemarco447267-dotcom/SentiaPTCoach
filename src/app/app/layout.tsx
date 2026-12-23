import { preconnect } from "react-dom";
// Styles only the in-app screens use (F32): the landing, legal and sign-in pages never download them.
import "./app.css";
import { AppShell } from "@/components/app-shell";
import { SENTIA_API_URL } from "@/lib/api-config";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  // Every app page asks the Sentia API for /health and quotes right after it loads: open that
  // connection (DNS + TLS) while the page's scripts download. Same host the CSP already allows.
  preconnect(SENTIA_API_URL, { crossOrigin: "anonymous" });
  return <AppShell>{children}</AppShell>;
}
