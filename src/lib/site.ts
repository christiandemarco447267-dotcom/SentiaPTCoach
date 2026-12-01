// Canonical public URL of the deployed site, resolved at build time:
//   1. NEXT_PUBLIC_SITE_URL (what the deploy workflow passes in for the custom domain);
//   2. otherwise, on a GitHub Actions runner building for a github.io sub-path (a non-empty
//      PAGES_BASE_PATH / NEXT_PUBLIC_BASE_PATH), https://<owner>.github.io<base path>/;
//   3. otherwise the production domain, https://sentiacoach.com/.
// The live site is https://sentiacoach.com (see CUSTOM_DOMAIN.md), so every local build and
// every build without an explicit address points canonical URLs, share cards, the sitemap and
// robots.txt at that domain.
export const PRODUCTION_URL = "https://sentiacoach.com";
const DEFAULT_OWNER = "christiandemarco447267-dotcom";

/** Normalize a base path to "" or "/segment" (leading slash, no trailing slash). */
export function normalizeBasePath(value: string | undefined): string {
  const trimmed = (value ?? "").trim().replace(/^\/+|\/+$/g, "");
  return trimmed ? `/${trimmed}` : "";
}

/** Resolve the canonical site URL from build-time environment variables (pure; unit-tested). */
export function resolveSiteUrl(env: Record<string, string | undefined>): string {
  const explicit = env.NEXT_PUBLIC_SITE_URL?.trim();
  if (explicit) return `${explicit.replace(/\/+$/, "")}/`;
  const basePath = normalizeBasePath(env.PAGES_BASE_PATH || env.NEXT_PUBLIC_BASE_PATH);
  if (basePath) {
    const owner = (env.GITHUB_REPOSITORY_OWNER || env.GITHUB_REPOSITORY?.split("/")[0] || DEFAULT_OWNER).toLowerCase();
    return `https://${owner}.github.io${basePath}/`;
  }
  return `${PRODUCTION_URL}/`;
}

/** Absolute site URL, always ending in a single "/". */
export const SITE_URL = resolveSiteUrl({
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  GITHUB_REPOSITORY_OWNER: process.env.GITHUB_REPOSITORY_OWNER,
  GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
  PAGES_BASE_PATH: process.env.PAGES_BASE_PATH,
  NEXT_PUBLIC_BASE_PATH: process.env.NEXT_PUBLIC_BASE_PATH,
});

export const SITE_NAME = "Sentia";
export const SITE_TAGLINE = "Invest with process";
export const SITE_TITLE = `${SITE_NAME} — ${SITE_TAGLINE}`;
export const SITE_DESCRIPTION =
  "A focused paper-trading coach: real buy/sell simulation, portfolio and allocation tracking, investment theses, and portfolio-aware insights — with local-first, validated data.";

/** Build an absolute URL for a site path (e.g. "/app/trade") under SITE_URL. */
export function siteUrl(path = "/"): string {
  return new URL(path.replace(/^\/+/, ""), SITE_URL).toString();
}

/** Static exports use `trailingSlash: true`, so canonical page URLs end in "/" there. */
const TRAILING_SLASH = process.env.GITHUB_PAGES === "true" || process.env.STATIC_EXPORT === "true";

/** Canonical absolute URL for a page path ("/privacy" → "https://sentiacoach.com/privacy/"). */
export function canonicalUrl(path: string, trailingSlash: boolean = TRAILING_SLASH): string {
  const clean = `/${path.replace(/^\/+|\/+$/g, "")}`;
  return siteUrl(clean === "/" || !trailingSlash ? clean : `${clean}/`);
}

// Static 1200x630 share image: real app screens (report card, journal, coach) + the feature list.
// "?v=" busts social-network caches when the image changes.
export const OG_IMAGE = {
  url: siteUrl("/og-image.png?v=2026-11"),
  width: 1200,
  height: 630,
  alt: `${SITE_NAME}: practice investing with a real process. Guided session, journal and reviews, challenges and badges, weekly report card, AI coach, price alerts, light and dark themes.`,
  type: "image/png",
};

/**
 * Page metadata with its own canonical URL and share card (Open Graph / Twitter), so a shared
 * /privacy link previews as "Privacy Policy · Sentia" at its own address instead of the home page.
 */
export function pageMetadata(path: string, meta: { title: string; description: string }) {
  const url = canonicalUrl(path);
  const title = `${meta.title} · ${SITE_NAME}`;
  return {
    title: meta.title,
    description: meta.description,
    alternates: { canonical: url },
    openGraph: { type: "website" as const, siteName: SITE_NAME, locale: "en_US", url, title, description: meta.description, images: [OG_IMAGE] },
    twitter: { card: "summary_large_image" as const, title, description: meta.description, images: [OG_IMAGE] },
  };
}


/** The one-line disclaimer shown at onboarding, in Settings → About, and in store listings. */
export const SIM_DISCLAIMER = "Simulated paper trading. No real money. Not investment advice.";

/** Public web pages the app stores ask for (privacy policy URL, account-deletion URL, support URL). */
export const PUBLIC_PAGES = {
  privacy: "/privacy/",
  terms: "/terms/",
  support: "/support/",
  deleteAccount: "/delete-account/",
} as const;
