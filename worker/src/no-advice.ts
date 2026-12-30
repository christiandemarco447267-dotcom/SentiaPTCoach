// Dec 29, 2026: the Compare Coach's post-filter (no imports, so the app's tests can use it too).

/** Words and phrases that read as personal advice or a verdict (whole sentences containing them are dropped). */
export const ADVICE_PATTERNS: RegExp[] = [
  /\b(buy|buys|buying|bought|sell|sells|selling|sold|hold|holding)\b/i,
  /\bshould\b/i,
  /\brecommend/i,
  /\b(better|best|worse|worst|good|great|smart|safer|safest)\s+(investment|buy|pick|stock|choice|bet|deal|option)s?\b/i,
  /\b(under|over)valued\b/i,
  /\binvest(ing)?\s+in\b/i,
  /\b(cheap|cheaper|expensive|bargain|steal)\b/i,
  /\b(will|going to)\s+(rise|fall|go up|go down|outperform|underperform|beat)\b/i,
  /\bprice target/i,
];

export function hasAdvice(text: string): boolean {
  return ADVICE_PATTERNS.some((re) => re.test(text));
}
