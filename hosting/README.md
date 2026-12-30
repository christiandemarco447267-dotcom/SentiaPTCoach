# Website hosting (sentiacoach.com)

Since Dec 23, 2026 the website is served by **Cloudflare Workers static assets** (Free plan), not
GitHub Pages (whose terms don't fit a paid commercial service).

| What | Where |
| --- | --- |
| Site files | `npm run build:pages` → `out/` (static export, unchanged) |
| Worker `sentia-site` | `hosting/wrangler.toml` – static assets (free and unlimited). Only `/video/*` runs the small script `hosting/site-worker.ts` (`run_worker_first`), which answers byte-range requests with 206 so Safari/iPhone can play the landing promo video; the asset store alone ignores `Range` and always sends the whole file. Video files carry a version in their name (`…-v1.mp4`) and are cached for a year: a new cut needs a new name. |
| Live address | zone Worker route `sentiacoach.com/*` → `sentia-site` |
| Preview address | https://sentia-site.sentiacoach.workers.dev |
| `www` | zone Worker route `www.sentiacoach.com/*` → `sentia-www` (`hosting/www-redirect/`), 301 to the apex, path + query kept |
| Headers | `hosting/_headers` (CSP and security headers, same values as the zone's "Sentia security headers" transform rule, which still runs too; 1-year immutable cache on `/_next/static/*`) |
| URL rules | `hosting/prepare.sh` writes `out/_redirects`: `/folder` → `/folder/` 301, `/offline.html` served with 200 |
| Deploy | `.github/workflows/deploy-site.yml`: after CI passes on main, build, deploy both Workers, then `hosting/verify-live.sh` + API check. Uses the repo secret `CLOUDFLARE_API_TOKEN`. |
| HTTPS | Cloudflare edge certificate; "Always use HTTPS" + HSTS as before |

Unchanged: `api.sentiacoach.com` (Worker `sentia-api`, `worker/`), all email DNS (MX, SPF, DKIM, DMARC, autodiscover), CAA.

**CSP:** any new host the browser calls must be added to `hosting/_headers` AND the Cloudflare rule. Never loosen it.

## Check the live site
```sh
bash hosting/verify-live.sh https://sentiacoach.com                     # live
bash hosting/verify-live.sh https://sentia-site.sentiacoach.workers.dev # preview
bash hosting/verify-billing.sh            # live billing endpoints, read-only: signed-out checkout/portal 401, unsigned webhook 400
```
Both run after every site release (deploy-site.yml); verify-billing.sh also runs after every Worker deploy.

## Roll back to GitHub Pages (minutes, no DNS change)
The apex DNS records still point at GitHub Pages (proxied), so the Worker routes sit in front of it.
1. Actions → "Deploy to GitHub Pages (rollback only)" → Run workflow on main (refreshes the old copy).
2. Cloudflare → sentiacoach.com → Workers Routes: delete `sentiacoach.com/*` and `www.sentiacoach.com/*`.
   Traffic goes straight back to GitHub Pages (GitHub itself redirects www → apex).
3. Restore the `workflow_run` trigger in `deploy-pages.yml` and remove it from `deploy-site.yml`.
