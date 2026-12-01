# Custom domain: sentiacoach.com

The site lives at **https://sentiacoach.com** (GitHub Pages with a custom domain). The old address,
`https://christiandemarco447267-dotcom.github.io/SentiaPTCoach/`, redirects there automatically.

What the code does for the domain:
- builds the site for the domain root (no `/SentiaPTCoach` in links),
- uses `https://sentiacoach.com` for page metadata, canonical links, share previews, the sitemap and robots.txt,
- writes the `CNAME` file GitHub Pages needs on every deploy.

The deploy workflow reads the repository variable `PAGES_CUSTOM_DOMAIN` and falls back to
`sentiacoach.com` when it is unset, so the live setup doesn't depend on the variable. The steps below
are kept for reference, e.g. if you ever move to a different domain.

---

## 1. Buy the domain (your choice of registrar)

Any registrar works (Cloudflare Registrar, Namecheap, Porkbun, Google/Squarespace Domains…). A
subdomain of a domain you already own (e.g. `app.yourname.com`) works too.

## 2. Point DNS at GitHub Pages

In your registrar's DNS settings:

**For a subdomain** like `app.example.com` — one record:

| Type | Name | Value |
| --- | --- | --- |
| CNAME | `app` | `christiandemarco447267-dotcom.github.io` |

**For the bare domain** like `example.com` — four A records (and optionally AAAA for IPv6):

| Type | Name | Value |
| --- | --- | --- |
| A | `@` | `185.199.108.153` |
| A | `@` | `185.199.109.153` |
| A | `@` | `185.199.110.153` |
| A | `@` | `185.199.111.153` |
| CNAME | `www` | `christiandemarco447267-dotcom.github.io` |

(These are GitHub's published Pages addresses: <https://docs.github.com/pages/configuring-a-custom-domain-for-your-github-pages-site>.)

Optional but recommended: in GitHub → your profile **Settings → Pages → Add a domain**, verify the
domain so nobody else can claim it on GitHub.

## 3. Tell the deploy workflow

GitHub → the repo → **Settings** → **Secrets and variables** → **Actions** → **Variables** →
**New repository variable**:

| Name | Value |
| --- | --- |
| `PAGES_CUSTOM_DOMAIN` | `app.example.com` (just the domain: no `https://`, no slash) |

Then **Actions** → **Deploy to GitHub Pages** → **Run workflow**.

## 4. Switch it on in Pages settings

Repo **Settings → Pages → Custom domain** → type the same domain → **Save**. Wait for the DNS check
(minutes to a few hours), then tick **Enforce HTTPS**.

## 5. Update the services that check the address

| Service | Where | What to add |
| --- | --- | --- |
| Sentia API (Cloudflare Worker), if deployed | `worker/wrangler.toml` → `ALLOWED_ORIGINS` | `,https://app.example.com` then `npx wrangler deploy`. `https://sentiacoach.com` and `https://www.sentiacoach.com` are already allowed, and the worker route is `api.sentiacoach.com`. |
| Firebase sign-in, if set up | Firebase console → Authentication → Settings → Authorized domains | `app.example.com` |
| App store listings / privacy URLs | `STORE_LISTING.md` | the new privacy, terms and support links |

## Going back to github.io

Remove the domain in **Settings → Pages**, then build with a base path instead of the domain (set the
workflow's `PAGES_CUSTOM_DOMAIN` fallback to empty, or locally `PAGES_BASE_PATH=/SentiaPTCoach npm run build:pages`)
and re-run the deploy.

## Notes

- Old `github.io/SentiaPTCoach/...` links redirect to the custom domain automatically once GitHub
  Pages has the domain.
- Saved data lives per address in each browser. People who used the old address start with a fresh
  demo workspace on the new one unless they **Export JSON** (Settings) on the old address and
  **Import JSON** on the new one, or sign in to an account (cloud sync).
- Local test build for a domain: `PAGES_CUSTOM_DOMAIN=app.example.com npm run build:pages` (writes
  `out/CNAME`).
