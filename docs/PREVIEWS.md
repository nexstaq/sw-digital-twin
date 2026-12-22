# Previews and sign-in

A preview deploy is for trying a change before production. Public repositories and the demo work on it with no setup. **Private repositories need sign-in, and sign-in needs three things a preview does not have by default:**

1. **A stable address.** GitHub only sends people back to callback addresses registered on the GitHub App, and each preview deploy gets a new random one. Register one fixed address (for example `https://sw-digital-twin-preview.vercel.app/api/auth/callback`) as an extra *Callback URL* on the GitHub App, then deploy previews with `scripts/deploy-preview.sh`, which moves that address to each new preview.
2. **The GitHub App settings in the Preview environment** (Vercel project, Settings, Environment Variables, tick *Preview*): `GITHUB_APP_ID`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_SLUG`. Vercel does not reveal secret values after they are saved, so they come from the GitHub App's own settings page (generate a new client secret or private key there if you no longer have them).
3. **Its own `SESSION_SECRET`:** generate a fresh one (`openssl rand -hex 32`) rather than reusing production's, so a preview can never mint a session that production accepts.

Leave `APP_URL` unset on Preview: without it the app answers on whatever address the request came to, which is what makes the stable alias work.

Also set `TWIN_WORKSPACES=1` on Preview to try the workspace page, and `OTLP_INGEST_KEY` to send it telemetry.

Without these, `/signin` says sign-in is not available at that address (it does not show an error), and private repositories cannot be opened there; use the production site for those.
