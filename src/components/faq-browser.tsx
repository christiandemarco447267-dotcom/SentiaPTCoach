"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { FAQ_CONTACT_EMAIL, FAQ_QUERY_MAX, faqParts, filterFaq, type FaqSection } from "@/lib/faq";

function Answer({ text }: { text: string }) {
  return (
    <p className="muted">
      {faqParts(text).map((part, i) =>
        part.href ? (
          part.href.startsWith("/") ? (
            <Link key={i} href={part.href} prefetch={false}>
              {part.text}
            </Link>
          ) : (
            <a key={i} href={part.href}>
              {part.text}
            </a>
          )
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </p>
  );
}

/**
 * /faq: questions grouped into sections as native <details> accordions (they work before the script
 * loads), plus a search box that filters them. A link to /faq#question-id opens that question.
 */
export function FaqBrowser({ sections }: { sections: FaqSection[] }) {
  const [query, setQuery] = useState("");
  const inputId = useId();
  const shown = useMemo(() => filterFaq(query, sections), [query, sections]);
  const matches = shown.reduce((n, s) => n + s.items.length, 0);
  const searching = query.trim().length > 0;

  useEffect(() => {
    const openFromHash = () => {
      const id = decodeURIComponent(window.location.hash.slice(1));
      if (!id) return;
      const el = document.getElementById(id);
      if (el instanceof HTMLDetailsElement) {
        el.open = true;
        el.scrollIntoView({ block: "start" });
      }
    };
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, []);

  return (
    <div className="faq-page stack gap-lg">
      <div className="faq-search" role="search">
        <label htmlFor={inputId} className="sr-only">
          Search the FAQ
        </label>
        <Search size={18} aria-hidden="true" className="faq-search-icon" />
        <input
          id={inputId}
          type="search"
          className="input faq-search-input"
          placeholder="Search questions, e.g. refund, leagues, code"
          value={query}
          maxLength={FAQ_QUERY_MAX}
          autoComplete="off"
          enterKeyHint="search"
          onChange={(e) => setQuery(e.target.value)}
        />
        {searching ? (
          <button type="button" className="btn btn-icon faq-search-clear" aria-label="Clear search" onClick={() => setQuery("")}>
            <X size={16} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <p className="small muted faq-count" role="status" aria-live="polite">
        {searching ? (matches ? `${matches} ${matches === 1 ? "answer matches" : "answers match"}.` : "") : ""}
      </p>

      {searching && !matches ? (
        <div className="faq-empty stack gap-sm">
          <strong>No answers match &ldquo;{query.trim()}&rdquo;.</strong>
          <span className="muted">
            Try another word, or email <a href={`mailto:${FAQ_CONTACT_EMAIL}?subject=${encodeURIComponent("Sentia question")}`}>{FAQ_CONTACT_EMAIL}</a> and we&apos;ll help.
          </span>
        </div>
      ) : null}

      {shown.map((section) => (
        <section key={section.id} className="faq-section stack gap-sm" aria-labelledby={`faq-sec-${section.id}`}>
          <h2 id={`faq-sec-${section.id}`}>{section.title}</h2>
          <div className="faq-list">
            {section.items.map((item) => (
              <details key={item.id} id={item.id} className="faq-item" open={searching ? true : undefined}>
                <summary>
                  <span>{item.q}</span>
                </summary>
                <Answer text={item.a} />
              </details>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
