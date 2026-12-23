/**
 * Drop every trailing "/" from a string ("https://x.com//" -> "https://x.com").
 * A plain loop instead of `.replace(/\/+$/, "")`: that regex backtracks quadratically on long runs of
 * "/" that aren't at the end (CodeQL js/polynomial-redos), and these strings come from config or URLs.
 */
export function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47 /* "/" */) end -= 1;
  return end === value.length ? value : value.slice(0, end);
}
