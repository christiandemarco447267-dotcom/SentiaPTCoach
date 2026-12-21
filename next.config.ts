import type { NextConfig } from "next";
import pkg from "./package.json";

// When building for GitHub Pages we produce a fully static export. The live site is served
// from the root of the custom domain https://sentiacoach.com (empty PAGES_BASE_PATH); a
// github.io/<repo>/ sub-path build still works if PAGES_BASE_PATH is set. The app is
// local-first, so it runs entirely in the browser with client-side demo market data.
const isPages = process.env.GITHUB_PAGES === "true";
const repo = process.env.PAGES_BASE_PATH ?? "";
// Firebase Hosting (and any other static host at the domain root): `npm run build:firebase`.
const isStaticRoot = process.env.STATIC_EXPORT === "true";

const nextConfig: NextConfig = {
  experimental: {
    // Keep upgrade reminders on the security policy (patch a published advisory, stay on this major).
    agentUpgrade: "security",
  },
  poweredByHeader: false,
  // Next's built-in client polyfills cover browsers older than Sentia's minimum (iOS / Safari 16):
  // swap them for a file that fills only what Safari 16 lacks (see src/polyfills/).
  turbopack: {
    resolveAlias: {
      "next/dist/build/polyfills/polyfill-module": "./src/polyfills/next-polyfill-module.js",
      "../build/polyfills/polyfill-module": "./src/polyfills/next-polyfill-module.js",
    },
  },
  // Exposed to the client for feedback context ("which version did this happen on?").
  env: { NEXT_PUBLIC_APP_VERSION: pkg.version },
  reactStrictMode: true,
  ...(isPages
    ? {
        output: "export",
        basePath: repo,
        assetPrefix: repo || undefined,
        images: { unoptimized: true },
        trailingSlash: true,
      }
    : isStaticRoot
      ? {
          output: "export",
          images: { unoptimized: true },
          trailingSlash: true,
        }
      : {}),
};

export default nextConfig;
