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
Elo changes can have at most one decimal place and must be from 0 to 10000. A
configured admin username cannot be changed or deleted, and is reserved from
new sign-ups.

Admins can ban non-admin accounts from the Admin panel. Banning revokes active
sign-in sessions; banned accounts remain searchable and can be unbanned from
their search result or the Banned Accounts panel. A banned account cannot sign
in and receives the message "This account is banned".

### In-game admin commands

Configured admins can enter these commands in the game chat:

- `/win` or `/lose` ends the current game immediately without changing Elo.
- `/undo [number]` undoes moves in a live game, defaulting to one move when
  the number is omitted. It can only be used by a player during their turn.
- `/swap` swaps the X/O pieces and player symbols without changing the turn.
- Bare `/kick` does nothing. `/kick x` or `/kick o` removes that player and
  ends a live game without changing Elo.
- `/kick all` closes the room and removes all players and spectators.
- Bare `/time` does nothing. `/time x|o|all set <seconds>`, `reduce <seconds>`,
  or `add <seconds>` updates the selected player's remaining game time (or
  both players when using `all`). `/time x|o|all reset` restores the selected
  time to the room's original game-time setting.

Ordinary chat messages do not start with `/`. All slash commands are
server-authorized and unavailable to non-admin accounts.
