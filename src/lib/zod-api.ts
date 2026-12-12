// The slice of Zod's API Sentia uses, as named re-exports. `src/lib/zod.ts` turns this into the
// `z` namespace. Importing names (instead of Zod's own `z` namespace object) lets the bundler
// drop what we never call: the full `z` namespace drags in every locale (~200 KB minified) and
// the JSON-Schema converters, which cost phones real parse/compile time on every /app page.
// Need another Zod helper? Add it here.
export { array, boolean, config, enum, literal, number, object, string, unknown, ZodError } from "zod";
export type { infer, input, output, ZodType } from "zod";
