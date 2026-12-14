# Connect 5

## Persist account data on Render Free

Render Free services have an ephemeral filesystem, so JSON files stored on the
service are lost when it restarts, spins down, or redeploys. The app can use
PostgreSQL for persistent accounts, ratings, and sign-in sessions.

1. Create a PostgreSQL database with Neon.
2. In the Render web service's **Environment** settings, add `DATABASE_URL` with
   the pooled connection string from Neon.
3. Deploy the app. It creates its database tables on startup.

Keep the connection string private; do not commit it to GitHub. If `DATABASE_URL`
is not set, local development uses JSON files in `data/` instead.

Existing accounts in JSON files are not automatically copied into PostgreSQL.

## Admin Elo panel

Set `ADMIN_USERNAMES` in the server environment to a comma-separated list of
existing admin usernames. For this account, use `lightfeb123` (the `@` prefix
is optional). On Render, add it under the service's **Environment** settings;
for local PowerShell, set `$env:ADMIN_USERNAMES = "lightfeb123"` before running
`npm start`. Restart the server after changing the setting.

Only signed-in accounts on this list can search accounts or change Elo. Admin
Elo changes must be whole numbers from 0 to 10000. A configured admin username
cannot be changed or deleted, and is reserved from new sign-ups.
