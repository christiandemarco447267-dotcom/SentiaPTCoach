"use client";

// "Find stocks" filters (Dec 29, 2026): sector, industry, size, dividend and a "what they sell" search
// over Sentia's curated list of liquid US stocks and ETFs. Real company data (Finnhub via the Sentia API)
// fills in industry, market value and dividend; anything missing shows "—" and is never guessed into a
// filter. Used on the Markets page and in the Trade page's "Browse stocks" dialog.
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  asOfLabel,
  capOrDash,
  explorerRows,
  fetchUniverse,
  filterExplorer,
  industriesOf,
  pctOrDash,
  SIZE_LABELS,
  type ExplorerFilter,
  type ExplorerRow,
  type SizeBucket,
  type UniverseAnswer,
} from "@/lib/fundamentals";
import { SECTORS, type Sector } from "@/lib/sectors";
import { SymBadge } from "./sym-name";

const PAGE = 25;
const FILTER_SECTORS = SECTORS.filter((s) => s !== "Other");

/** Loads the curated list's real data; asks again while the server is still filling it (a few times). */
export function useUniverse(): { data: UniverseAnswer | null; loading: boolean } {
  const [data, setData] = useState<UniverseAnswer | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    let tries = 0;
    let timer: number | undefined;
    const load = async () => {
      const d = await fetchUniverse();
      if (!alive) return;
      if (d) setData(d);
      setLoading(false);
      tries += 1;
      if (d && d.pending > 0 && tries < 8) timer = window.setTimeout(load, 15_000);
    };
    void load();
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
    };
  }, []);
  return { data, loading };
}

export function StockExplorer({ onPick, compact = false }: { onPick?: (symbol: string) => void; compact?: boolean }) {
  const { data, loading } = useUniverse();
  const rows = useMemo(() => explorerRows(data?.rows ?? []), [data]);
  const [filter, setFilter] = useState<ExplorerFilter>({});
  const [shown, setShown] = useState(PAGE);
  const industries = useMemo(() => industriesOf(rows, filter.sector), [rows, filter.sector]);
  const results = useMemo(() => filterExplorer(rows, filter), [rows, filter]);
  const set = (patch: Partial<ExplorerFilter>) => {
    setFilter((f) => ({ ...f, ...patch }));
    setShown(PAGE);
  };
  const realCount = rows.filter((r) => r.real).length;
  const active = !!(filter.sector || filter.industry || filter.size || filter.dividend !== undefined || filter.q || filter.kind);

  return (
    <div className="stack gap-md mx-explorer" data-testid="stock-explorer">
      <div className="mx-filters">
        <div className="field">
          <label htmlFor="mx-q">What they sell</label>
          <input
            id="mx-q"
            className="input"
            type="search"
            placeholder="e.g. chips, coffee, cloud, insurance"
            value={filter.q ?? ""}
            onChange={(e) => set({ q: e.target.value })}
            autoComplete="off"
          />
        </div>
        <div className="field">
          <label htmlFor="mx-sector">Sector</label>
          <select id="mx-sector" className="input" value={filter.sector ?? ""} onChange={(e) => set({ sector: e.target.value as Sector | "", industry: "" })}>
            <option value="">Any sector</option>
            {FILTER_SECTORS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="mx-industry">Industry</label>
          <select id="mx-industry" className="input" value={filter.industry ?? ""} onChange={(e) => set({ industry: e.target.value })} disabled={!industries.length}>
            <option value="">{industries.length ? "Any industry" : "Loading industries…"}</option>
            {industries.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="mx-size">Size</label>
          <select id="mx-size" className="input" value={filter.size ?? ""} onChange={(e) => set({ size: e.target.value as SizeBucket | "" })}>
            <option value="">Any size</option>
            {(Object.keys(SIZE_LABELS) as SizeBucket[]).map((k) => (
              <option key={k} value={k}>
                {SIZE_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="mx-div">Dividend</label>
          <select
            id="mx-div"
            className="input"
            value={filter.dividend === undefined ? "" : filter.dividend ? "yes" : "no"}
            onChange={(e) => set({ dividend: e.target.value === "" ? undefined : e.target.value === "yes" })}
          >
            <option value="">Any</option>
            <option value="yes">Pays a dividend</option>
            <option value="no">No dividend</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="mx-kind">Type</label>
          <select id="mx-kind" className="input" value={filter.kind ?? ""} onChange={(e) => set({ kind: e.target.value as ExplorerFilter["kind"] })}>
            <option value="">Stocks and ETFs</option>
            <option value="stock">Stocks only</option>
            <option value="etf">ETFs only</option>
          </select>
        </div>
      </div>

      <div className="row between wrap gap-sm">
        <span className="small muted" role="status" aria-live="polite">
          {results.length} of {rows.length} match{active ? "" : " (no filters yet)"}
        </span>
        {active ? (
          <button type="button" className="btn btn-sm" onClick={() => set({ sector: "", industry: "", size: "", dividend: undefined, q: "", kind: "" })}>
            Clear filters
          </button>
        ) : null}
      </div>

      <ul className="list mx-results" aria-label="Matching stocks and ETFs">
        {results.slice(0, shown).map((r) => (
          <ExplorerItem key={r.symbol} row={r} onPick={onPick} compact={compact} />
        ))}
        {results.length === 0 ? <li className="small muted">Nothing matches. Try fewer filters or another word.</li> : null}
      </ul>
      {results.length > shown ? (
        <button type="button" className="btn btn-sm" onClick={() => setShown((n) => n + PAGE)}>
          Show more ({results.length - shown} left)
        </button>
      ) : null}

      <p className="small dim" style={{ margin: 0 }} data-testid="explorer-source">
        {loading && !data
          ? "Loading company data…"
          : data
            ? `Company data: ${data.source}, as of ${asOfLabel(data.asOf)} (${realCount} of ${rows.length} loaded${data.pending > 0 ? ", the rest is on its way" : ""}). `
            : "Company data is unavailable right now, so sizes and dividends show “—”. "}
        Size and dividend filters only include stocks with real data. “—” means not available. Sectors and “what they sell” are Sentia’s own labels. For learning only, not a recommendation.
      </p>
    </div>
  );
}

function ExplorerItem({ row, onPick, compact }: { row: ExplorerRow; onPick?: (symbol: string) => void; compact: boolean }) {
  const detail = [row.sector, row.industry && row.industry !== row.sector ? row.industry : null].filter(Boolean).join(" · ");
  return (
    <li className="list-row mx-row" data-symbol={row.symbol}>
      <SymBadge symbol={row.symbol} />
      <div className="grow stack" style={{ gap: 2, minWidth: 0 }}>
        <strong>
          {row.symbol} <span className="small muted">{row.name}</span>
        </strong>
        <span className="small dim">{detail}</span>
        {!compact ? <span className="small muted mx-sells">Sells: {row.sells}</span> : null}
      </div>
      <dl className="mx-facts">
        <div>
          <dt>Size</dt>
          <dd>{row.kind === "etf" ? "ETF" : capOrDash(row.marketCap)}</dd>
        </div>
        <div>
          <dt>Dividend</dt>
          <dd>{row.dividendYield === null ? "—" : row.dividendYield > 0 ? pctOrDash(row.dividendYield, false, 2) : "None"}</dd>
        </div>
      </dl>
      <div className="row gap-sm">
        {onPick ? (
          <button type="button" className="btn btn-sm btn-primary" onClick={() => onPick(row.symbol)} aria-label={`Pick ${row.symbol}`}>
            Pick
          </button>
        ) : (
          <>
            <Link href={`/app/trade?symbol=${encodeURIComponent(row.symbol)}`} className="btn btn-sm" aria-label={`Trade ${row.symbol}`}>
              Trade
            </Link>
            {row.kind === "stock" ? (
              <Link href={`/app/trade?symbol=${encodeURIComponent(row.symbol)}&compare=1`} className="btn btn-sm" aria-label={`Compare ${row.symbol} with peers`}>
                Compare
              </Link>
            ) : null}
          </>
        )}
      </div>
    </li>
  );
}
