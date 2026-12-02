import type { ReactNode } from "react";
import { optionalClause } from "@/lib/legal";

/**
 * An optional legal clause. It renders on the live site only when its switch in src/lib/legal.ts is on.
 * In the attorney-review build (NEXT_PUBLIC_LEGAL_DRAFT=1) it always renders, labelled as an option.
 */
export function OptionalClause({ enabled, label, children }: { enabled: boolean; label: string; children: ReactNode }) {
  const { show, draftLabel } = optionalClause(enabled);
  if (!show) return null;
  return (
    <div className={draftLabel ? "legal-note stack gap-sm" : "stack gap-sm"} data-optional-clause={label}>
      {draftLabel ? (
        <p className="small">
          <strong>
            Optional clause: for attorney decision ({label}). {enabled ? "Currently ON." : "Currently OFF: not shown on the live site."}
          </strong>
        </p>
      ) : null}
      {children}
    </div>
  );
}
