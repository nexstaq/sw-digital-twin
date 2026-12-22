#!/usr/bin/env bash
# Deploys a PREVIEW (never production) and points a stable address at it, so GitHub sign-in can work on previews.
#
# A GitHub App only accepts callback addresses it has been told about, and every preview deploy gets a new random address. So register
# ONE stable address (default below) as a callback URL on the GitHub App, and this script moves it to each new preview.
#   PREVIEW_ALIAS=my-name.vercel.app scripts/deploy-preview.sh
# Sign-in on the preview also needs the GitHub App settings in the Preview environment (see docs/PREVIEWS.md).
set -euo pipefail
ALIAS="${PREVIEW_ALIAS:-sw-digital-twin-preview.vercel.app}"
OUT="$(vercel deploy --yes 2>&1)"
URL="$(printf '%s\n' "$OUT" | grep -Eo 'https://[a-z0-9-]+\.vercel\.app' | head -1)"
[ -n "$URL" ] || { printf '%s\n' "$OUT" >&2; echo "Could not find the preview address in the deploy output." >&2; exit 1; }
vercel alias set "$URL" "$ALIAS" >/dev/null
echo "Preview: $URL"
echo "Stable:  https://$ALIAS"
