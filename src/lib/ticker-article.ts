/**
 * Dec 30, 2026: "a" or "an" before a ticker read letter by letter ("an MSFT headline", "a WMT headline").
 * Tickers are spoken as letters, so the choice follows how the first letter's name sounds:
 * A, E, F, H, I, L, M, N, O, R, S, X start with a vowel sound ("an"); every other letter takes "a".
 */
const VOWEL_SOUND_LETTERS = new Set(["A", "E", "F", "H", "I", "L", "M", "N", "O", "R", "S", "X"]);

export function tickerArticle(symbol: string): "a" | "an" {
  const first = symbol.trim().charAt(0).toUpperCase();
  return VOWEL_SOUND_LETTERS.has(first) ? "an" : "a";
}
