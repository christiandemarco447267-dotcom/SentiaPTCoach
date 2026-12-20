// Build a Zod schema on first use instead of at module load.
//
// Creating Zod schemas is real script work on phones, and most pages never parse anything on
// first paint. `lazySchema(() => z.object(...))` returns a getter that builds the schema once,
// the first time it is called, and hands back the same instance afterwards.
export function lazySchema<T>(build: () => T): () => T {
  let schema: T | undefined;
  let built = false;
  return () => {
    if (!built) {
      schema = build();
      built = true;
    }
    return schema as T;
  };
}

type Parser = { parse(data: unknown): unknown; safeParse(data: unknown): unknown };

/**
 * A stand-in exposing a lazily built schema's parse/safeParse, so call sites like
 * `FooSchema.safeParse(x)` keep working while the schema itself is built on first use.
 */
export function lazyParser<S extends Parser>(get: () => S) {
  return {
    parse: (data: unknown) => get().parse(data) as ReturnType<S["parse"]>,
    safeParse: (data: unknown) => get().safeParse(data) as ReturnType<S["safeParse"]>,
  };
}
