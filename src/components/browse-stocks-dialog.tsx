"use client";

// Trade → "Browse stocks" (Dec 29, 2026): the Markets stock filters in a dialog; picking one fills the symbol.
import { Dialog } from "./dialog";
import { StockExplorer } from "./stock-explorer";

export function BrowseStocksDialog({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (symbol: string) => void }) {
  return (
    <Dialog open={open} onClose={onClose} labelledBy="browse-title" className="mx-modal">
      <div className="row between gap-sm">
        <h2 id="browse-title" style={{ margin: 0, fontSize: "1.15rem" }}>
          Browse stocks
        </h2>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Close
        </button>
      </div>
      <p className="small muted" style={{ margin: "4px 0 12px" }}>
        Filter by sector, industry, size, dividend or what they sell, then pick one to practice with.
      </p>
      <StockExplorer
        compact
        onPick={(s) => {
          onPick(s);
          onClose();
        }}
      />
    </Dialog>
  );
}
