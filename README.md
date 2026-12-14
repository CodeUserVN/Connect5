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
