"use client";

import { lazy, Suspense } from "react";
import { assetPath } from "@/lib/asset";
import type { StatusScreen } from "./status-screen";

type Props = Parameters<typeof StatusScreen>[0];

/** A plain version of the error screen: shown while the branded one loads, or if it can't load. */
function PlainStatus({ title, body, actions }: Props) {
  return (
    <main className="landing status-screen">
      <div className="container status-inner stack gap-lg">
        <div className="panel panel-pad-lg stack gap-md status-card">
          <h1 className="display-xl status-title">{title}</h1>
          <p className="muted">{body}</p>
          <div className="row wrap gap-sm">
            {/* A full page load on purpose: the app's scripts may be what failed. */}
            <a href={assetPath("/")} className="btn btn-primary">
              Back to home
            </a>
            {actions}
          </div>
        </div>
      </div>
    </main>
  );
}

// The error boundaries are part of every page, but the branded screen is only needed when
// something breaks, so its code (links, footer) loads then instead of with every page.
const BrandedStatus = lazy(() =>
  import("./status-screen")
    .then((m) => ({ default: m.StatusScreen }))
    .catch(() => ({ default: PlainStatus })),
);

/** The error boundaries' screen (error.tsx, global-error.tsx). */
export function ErrorScreen(props: Props) {
  return (
    <Suspense fallback={<PlainStatus {...props} />}>
      <BrandedStatus {...props} />
    </Suspense>
  );
}
