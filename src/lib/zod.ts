import * as z from "./zod-api";

// Zod v4 probes for `new Function` support (its JIT fast path) the first time it parses an
// object. The site's Content-Security-Policy (set at the Cloudflare edge) has no 'unsafe-eval',
// so that probe shows up as a CSP violation in the console. Jitless mode skips the probe and
// uses the plain interpreter, which is plenty fast for our small schemas.
z.config({ jitless: true });

// Only the Zod functions listed in ./zod-api are bundled (see the note there).
export { z };
