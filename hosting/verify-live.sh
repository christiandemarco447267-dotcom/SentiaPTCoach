#!/usr/bin/env bash
# Check the deployed website: routes, redirects, 404, security.txt, security headers and caching.
#   hosting/verify-live.sh https://sentiacoach.com            (live; also checks www → apex)
#   hosting/verify-live.sh https://sentia-site.sentiacoach.workers.dev   (preview address)
# Exits non-zero on the first hard failure. Run from the repo root (reads hosting/_headers).
set -u
BASE="${1:-https://sentiacoach.com}"
BASE="${BASE%/}"
fail=0
bad() { echo "::error::$*"; fail=1; }
hdr() { # url header-name → value (last response, no redirects followed)
  curl -s -o /dev/null -D - "$1" | tr -d '\r' | awk -v h="$(echo "$2" | tr 'A-Z' 'a-z')" -F': ' 'tolower($1)==h{sub(/^[^:]*: /,""); v=$0} END{print v}'
}
code() { curl -s -o /dev/null -w '%{http_code}' "$1"; }
want_csp=$(grep '^ *Content-Security-Policy:' hosting/_headers | sed 's/^ *Content-Security-Policy: //')

for p in / /app/ /app/trade/ "/invite/?c=TEST1234" /delete-account/ /pricing/ /privacy/ /terms/ /support/ /faq/ /about/ /.well-known/security.txt /sw.js /manifest.webmanifest /robots.txt /sitemap.xml /offline.html; do
  c=$(code "$BASE$p"); [ "$c" = "200" ] && echo "ok 200 $p" || bad "$p -> $c (want 200)"
done
for p in /app /app/trade /delete-account; do
  c=$(code "$BASE$p"); loc=$(hdr "$BASE$p" location)
  case "$c" in 301|302|307|308) ;; *) bad "$p -> $c (want a redirect to $p/)";; esac
  case "$loc" in */"${p#/}"/|"$p"/) echo "ok $c $p -> $loc";; *) bad "$p redirects to '$loc' (want $p/)";; esac
done
c=$(code "$BASE/no-such-page-$$"); [ "$c" = "404" ] && echo "ok 404 unknown path" || bad "unknown path -> $c (want 404)"
curl -s "$BASE/no-such-page-$$" | grep -qi '<html' && echo "ok 404 page has HTML" || bad "404 page body is not HTML"
ct=$(hdr "$BASE/.well-known/security.txt" content-type); case "$ct" in text/plain*) echo "ok security.txt $ct";; *) bad "security.txt content-type '$ct'";; esac
curl -s "$BASE/.well-known/security.txt" | grep -q '^Contact:' && echo "ok security.txt has Contact" || bad "security.txt has no Contact line"

for p in / /app/ /.well-known/security.txt /no-such-page-$$; do
  [ "$(hdr "$BASE$p" content-security-policy)" = "$want_csp" ] || bad "$p: CSP differs from hosting/_headers"
  [ "$(hdr "$BASE$p" x-frame-options)" = "DENY" ] || bad "$p: X-Frame-Options"
  [ "$(hdr "$BASE$p" x-content-type-options)" = "nosniff" ] || bad "$p: X-Content-Type-Options"
  [ "$(hdr "$BASE$p" strict-transport-security)" = "max-age=31536000; includeSubDomains" ] || bad "$p: HSTS"
  [ "$(hdr "$BASE$p" referrer-policy)" = "strict-origin-when-cross-origin" ] || bad "$p: Referrer-Policy"
  [ "$(hdr "$BASE$p" permissions-policy)" = "camera=(), microphone=(), geolocation=(), payment=()" ] || bad "$p: Permissions-Policy"
  [ "$(hdr "$BASE$p" cross-origin-opener-policy)" = "same-origin-allow-popups" ] || bad "$p: COOP"
done
[ $fail = 0 ] && echo "ok security headers on /, /app/, security.txt, 404"

asset=$(curl -s "$BASE/" | grep -o '/_next/static/[^"]*\.js' | head -1)
if [ -n "$asset" ]; then
  cc=$(hdr "$BASE$asset" cache-control)
  case "$cc" in *max-age=31536000*immutable*) echo "ok $asset cache: $cc";; *) bad "$asset cache-control '$cc'";; esac
else bad "no /_next/static asset found on /"; fi

# Promo video: Safari needs byte ranges (hosting/site-worker.ts answers /video/* with 206).
vid="$BASE/video/sentia-promo-wide-v4.mp4"
vr=$(curl -s -o /dev/null -D - -H 'Range: bytes=0-1' -H 'Accept-Encoding: identity' "$vid" | tr -d '\r')
if echo "$vr" | grep -q '^HTTP/[0-9.]* 206' && echo "$vr" | grep -qi '^content-range: bytes 0-1/[0-9]*$' && echo "$vr" | grep -qi '^content-length: 2$'; then echo "ok video range 206"; else bad "video $vid: Range bytes=0-1 did not answer 206 + Content-Range + Content-Length 2"; fi
# Dec 31: a bounded middle range comes back whole (Apple's player gives up on a short part)
n=$(curl -s -o /dev/null -w '%{http_code} %{size_download}' -H 'Range: bytes=100000-199999' -H 'Accept-Encoding: gzip, deflate, br' "$vid")
[ "$n" = "206 100000" ] && echo "ok video middle range exact" || bad "video middle range: $n (want 206 100000)"
# ... the whole file is never compressed and still says Accept-Ranges
fr=$(curl -s -o /dev/null -D - -H 'Accept-Encoding: gzip, deflate, br' "$vid" | tr -d '\r')
if echo "$fr" | grep -qi '^content-encoding:'; then bad "video full GET is compressed"; elif echo "$fr" | grep -qi '^accept-ranges: bytes'; then echo "ok video full GET uncompressed + Accept-Ranges"; else bad "video full GET has no Accept-Ranges"; fi
# ... older cut names still play (stale pages / caches)
old=$(curl -s -o /dev/null -w '%{http_code}' -H 'Range: bytes=0-1' "$BASE/video/sentia-promo-vertical-v3.mp4")
[ "$old" = "206" ] && echo "ok old video name -> current cut" || bad "old video name: $old"
# Dec 31 PM: no <track> on the promo <video> (iOS fails the whole video on it), and the service worker that never
# touches media (v5+) is live.
home=$(curl -s "$BASE/")
echo "$home" | grep -q '<track' && bad "landing HTML still has a <track>" || echo "ok no <track> on the promo video"
swv=$(curl -s "$BASE/sw.js" | grep -o 'const VERSION = "v[0-9]*"' | grep -o '[0-9]*')
[ -n "$swv" ] && [ "$swv" -ge 5 ] && echo "ok sw.js VERSION v$swv (media bypass)" || bad "sw.js VERSION '$swv' (want >= 5)"

if [ "$BASE" = "https://sentiacoach.com" ]; then
  c=$(code "https://www.sentiacoach.com/app/?x=1"); loc=$(hdr "https://www.sentiacoach.com/app/?x=1" location)
  [ "$c" = "301" ] && [ "$loc" = "https://sentiacoach.com/app/?x=1" ] && echo "ok www -> apex 301" || bad "www -> $c $loc"
  c=$(code "http://sentiacoach.com/app/"); loc=$(hdr "http://sentiacoach.com/app/" location)
  case "$c" in 301|308) [ "$loc" = "https://sentiacoach.com/app/" ] && echo "ok http -> https $c" || bad "http -> $loc";; *) bad "http -> $c";; esac
fi
exit $fail
