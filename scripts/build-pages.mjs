#!/usr/bin/env node
// Local reproduction of the GitHub Pages build (.github/workflows/deploy-pages.yml):
// a static export for the custom domain https://sentiacoach.com (no base path + out/CNAME) → ./out.
//   npm run build:pages                                   (sentiacoach.com, the live setup)
//   PAGES_CUSTOM_DOMAIN=other.example.org npm run build:pages   (another domain)
//   PAGES_BASE_PATH=/SentiaPTCoach npm run build:pages     (old github.io sub-path build)
// Like CI, the server-only API routes and proxy are moved aside for the build and restored after.
import { spawnSync } from "node:child_process";
import { resolvePagesSite } from "./pages-site.mjs";
import { writeFileSync } from "node:fs";
import { withStash } from "./static-stash.mjs";
import path from "node:path";

const root = process.cwd();
const site = resolvePagesSite({
  customDomain: process.env.PAGES_CUSTOM_DOMAIN ?? (process.env.PAGES_BASE_PATH ? "" : "sentiacoach.com"),
  pagesBasePath: process.env.PAGES_BASE_PATH ?? "/SentiaPTCoach",
  pagesBaseUrl: process.env.NEXT_PUBLIC_SITE_URL,
  repo: "SentiaPTCoach",
});
const base = site.basePath;
const status = withStash(root, () =>
  spawnSync("npx", ["next", "build"], {
    stdio: "inherit",
    env: {
      ...process.env,
      GITHUB_PAGES: "true",
      PAGES_BASE_PATH: base,
      NEXT_PUBLIC_BASE_PATH: base,
      NEXT_PUBLIC_STATIC_EXPORT: "true",
      ...(site.siteUrl ? { NEXT_PUBLIC_SITE_URL: site.siteUrl } : {}),
    },
    shell: process.platform === "win32",
  }).status ?? 1,
);
if (status === 0) {
  writeFileSync(path.join(root, "out", ".nojekyll"), "");
  if (site.domain) writeFileSync(path.join(root, "out", "CNAME"), `${site.domain}\n`);
}
process.exit(status);
