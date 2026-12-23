#!/usr/bin/env bash
# Post-release check of the live billing endpoints (F30). Read-only: it never signs in, never creates a
# Checkout session and never sends a signed Stripe event, so nothing is stored or charged.
#   hosting/verify-billing.sh                                  (https://api.sentiacoach.com)
#   hosting/verify-billing.sh https://sentia-api.example.workers.dev
# Checks: /health says billing is on; a signed-out Checkout or portal request is refused (401) before
# Stripe is asked; a webhook without Stripe's signature, or with a wrong one, is refused (400).
# Exits non-zero on the first set of failures.
set -u
API="${1:-https://api.sentiacoach.com}"
API="${API%/}"
ORIGIN="${VERIFY_ORIGIN:-https://sentiacoach.com}"
fail=0
bad() { echo "::error::$*"; fail=1; }
post() { # path [extra curl args...] → http code
  local p="$1"; shift
  curl -s -o /dev/null -w '%{http_code}' -X POST "$API$p" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' "$@"
}

health=$(curl -s "$API/health")
case "$health" in
  *'"ok":true'*) echo "ok /health" ;;
  *) bad "/health is not ok" ;;
esac
case "$health" in
  *'"billing":true'*) echo "ok /health billing:true" ;;
  *) bad "/health does not report billing:true (Stripe not configured on the live Worker?)" ;;
esac

c=$(post /billing/checkout --data '{"plan":"base"}')
[ "$c" = "401" ] && echo "ok signed-out checkout -> 401" || bad "signed-out /billing/checkout -> $c (want 401)"
c=$(post /billing/portal --data '{}')
[ "$c" = "401" ] && echo "ok signed-out portal -> 401" || bad "signed-out /billing/portal -> $c (want 401)"
c=$(post /billing/checkout -H 'Authorization: Bearer not-a-real-session' --data '{"plan":"base"}')
[ "$c" = "401" ] && echo "ok bogus-session checkout -> 401" || bad "bogus-session /billing/checkout -> $c (want 401)"

c=$(post /billing/webhook --data '{"id":"evt_verify_live_unsigned","type":"checkout.session.completed"}')
[ "$c" = "400" ] && echo "ok unsigned webhook -> 400" || bad "unsigned /billing/webhook -> $c (want 400)"
c=$(post /billing/webhook -H "Stripe-Signature: t=$(date +%s),v1=$(printf '0%.0s' $(seq 1 64))" --data '{"id":"evt_verify_live_badsig","type":"checkout.session.completed"}')
[ "$c" = "400" ] && echo "ok wrongly signed webhook -> 400" || bad "wrongly signed /billing/webhook -> $c (want 400)"

[ $fail = 0 ] && echo "ok live billing endpoints"
exit $fail
