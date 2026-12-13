# Connect 5

## Keep accounts on Render

Accounts, ratings, and sign-in sessions are stored as JSON files. Render's service
filesystem is temporary unless you attach a persistent disk, so without one these
files can be lost when the service restarts or deploys.

1. In the Render service settings, attach a persistent disk with mount path
   `/var/data`.
2. Add the environment variable `DATA_DIR` with value `/var/data`.
3. Redeploy the service.

The server stores `users.json` and `sessions.json` in `DATA_DIR`. If you already
have account data on the running service, copy those files to the disk before
restarting or redeploying; data already erased by an earlier restart cannot be
recovered from the app.
