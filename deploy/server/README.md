# Running the Palmdeck server (step 13)

One machine (a small VPS is enough) running three containers: **Postgres**, the **backend**, and **Caddy**, which gets and renews the HTTPS certificate by itself.
Only Caddy is reachable from the internet (ports 80 and 443). The database and the backend are not.

> **Status:** the stack was built and run for real on a laptop (HTTPS through Caddy, register/login, a WebSocket upgrade passing the proxy, migrations on first start, read-only container). The backup and restore round trip was also tried (a user came back intact). **Never deployed to a public server, and Let's Encrypt was not exercised** (a laptop only gets Caddy's local test certificate).

## 1. What you need
- A Linux server with Docker + the Compose plugin, a domain name (for example `palmdeck.example.com`) with an **A record pointing at the server**, and ports **80 and 443** open to the internet (nothing else).
- The PC connector requires `https://` for remote servers (plain http is accepted only for localhost), so the domain and certificate are not optional.

## 2. Configure
```bash
cd deploy/server
cp env.example .env
```
Fill in `.env` (the comments in the file say how to generate each value). **Back up** `JWT_SECRET`, `AI_KEY_ENCRYPTION_KEY`, `APPROVAL_SIGNING_KEY` and `DB_PASSWORD` in a password manager:
- losing `AI_KEY_ENCRYPTION_KEY` makes every user re-enter their AI key;
- changing `APPROVAL_SIGNING_KEY` makes every paired PC refuse approvals until it is re-paired;
- changing `JWT_SECRET` signs everyone out.

Optional push: put the Firebase service-account JSON in `./secrets/fcm.json` and set `FCM_SERVICE_ACCOUNT_FILE=/run/secrets/fcm.json`. Never commit it (`secrets/` is git-ignored).

## 3. Start
```bash
docker compose up -d --build
docker compose ps                         # all three: running / healthy
curl https://YOUR-DOMAIN/health           # {"status":"ok",...}
docker compose logs app | head            # "applied migrations: ..." on the first start
```
The server **refuses to start** (and tells you why) if a secret is missing or weak, the database still has the development password, `PALMDECK_TRUST_PROXY` is not set, or private AI URLs are allowed. That is deliberate: `docker compose logs app` shows the list.

## 4. Point things at it
- **PC installer:** `.\install.ps1 -BackendUrl https://YOUR-DOMAIN` (see `../windows/README.md`).
- **Phone app:** type `https://YOUR-DOMAIN` in the Server field on the sign-in screen (or build the app with `EXPO_PUBLIC_API_URL`).

## 5. Operate
| Task | Command |
|---|---|
| Update to a new version | `git pull && docker compose up -d --build` (new migrations apply on start) |
| Logs | `docker compose logs -f app` |
| Backup the database | `./backup.sh` → keep the file **off this machine**; it is a secret |
| Restore | `gunzip -c backups/FILE.sql.gz \| docker compose exec -T db psql -U orvia orvia` (into an empty database) |
| Stop | `docker compose down` (data stays in the volumes; add `-v` ONLY to delete everything) |

Back up before every update. Test a restore once, on another machine, before you need it.

## 6. What the setup does for you (and what it does not)
**Does:** HTTPS with automatic renewal and HSTS; backend and database not exposed; backend runs as a non-root user with a read-only filesystem, no Linux capabilities and no privilege escalation; the real client address is used for rate limits (`PALMDECK_TRUST_PROXY=1`, exactly one proxy); request bodies capped at 27 MB; health checks; migrations on start.
**Does not:** a firewall (use your provider's: allow only 22, 80, 443); OS updates; monitoring or alerts; off-site backups; running several servers (the auto-migrate switch assumes one; with more, run `node dist/migrate-cli.js` once from a deploy step and unset `PALMDECK_AUTO_MIGRATE`); protection against a compromised server host (the connector does not trust the server for approvals, but you should still keep the host patched).
