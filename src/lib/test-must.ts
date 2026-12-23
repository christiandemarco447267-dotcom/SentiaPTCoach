/**
 * Test helper for `noUncheckedIndexedAccess`: returns the value, or throws (failing the test with a
 * clear message) when an index or key that the test expects to exist is missing.
 */
export function must<T>(value: T | undefined, what = "value"): T {
  if (value === undefined) throw new Error(`expected ${what} to be present`);
  return value;
}
