# Worker auto-deploy (Sentia API)

`.github/workflows/worker-deploy.yml` deploys the Cloudflare worker in `worker/` (the Sentia API at
https://api.sentiacoach.com) automatically:

- **Pull requests** that change `worker/**`: typecheck + tests only. Nothing is deployed.
- **Push to `main`** that changes `worker/**`, or **Actions → Worker deploy → Run workflow** on `main`:
  typecheck + tests, then `npx wrangler deploy` in `worker/`, then a check that `/health` answers 200.

Everything about the worker still comes from `worker/wrangler.toml`: `keep_vars = true` (variables set in
the Cloudflare dashboard survive a deploy), `workers_dev = true`, the `api.sentiacoach.com` custom domain,
the `SENTIA_KV` namespace and the cron triggers. Worker secrets (Stripe, Resend, admin token, …) are not
touched by a deploy.

If the token below is missing, the deploy job **skips with a notice** ("Worker deploy skipped") and the run
stays green; the worker simply isn't deployed until the token is added.

## One-time setup: the Cloudflare API token

1. Cloudflare dashboard → **My Profile → API Tokens → Create Token** → template **Edit Cloudflare Workers** → **Use template**.
2. Name it e.g. `github-actions-sentia-api` and check the permissions (the template already has these; the
   R2 line can be removed, Sentia doesn't use R2):

   | Scope   | Permission                | Level | Why |
   |---------|---------------------------|-------|-----|
   | Account | **Workers Scripts**       | Edit  | upload the worker, its cron triggers and the workers.dev address |
   | Account | **Workers KV Storage**    | Edit  | the `SENTIA_KV` binding |
   | Account | **Account Settings**      | Read  | wrangler reads the account |
   | Zone    | **Workers Routes**        | Edit  | the `api.sentiacoach.com` custom domain (`[[routes]] custom_domain = true`) |
   | Account | Workers Tail              | Read  | (template default; lets `wrangler tail` work) |
   | User    | User Details / Memberships | Read | (template default; wrangler's account lookup) |

   - **Account Resources:** Include → *your account* (id `e0e51de9532204a6e1c1fb39645fdb1d`).
   - **Zone Resources:** Include → Specific zone → **sentiacoach.com**.
   - Client IP filtering: leave empty (GitHub's runners use many IPs). A TTL is optional.
   - DNS Edit is **not** needed: the custom domain already exists, so wrangler only keeps it attached.
3. **Continue to summary → Create Token**, copy it (it's shown once).
4. GitHub → repo **SentiaPTCoach → Settings → Secrets and variables → Actions → New repository secret**:
   - Name: `CLOUDFLARE_API_TOKEN`
   - Secret: the token
5. Test it: **Actions → Worker deploy → Run workflow** (branch `main`). The "Deploy sentia-api to
   Cloudflare" job should end with `api.sentiacoach.com/health → 200`.

The account id is public and is set inside the workflow (`CLOUDFLARE_ACCOUNT_ID`), so no second secret is
needed. Never commit the token or paste it in chat.

## Manual deploy (still works)

```
cd worker && npx wrangler deploy
```
