# Deploying Paylock

Target: one Ubuntu 24.04 server running Paylock at `paylock.ml.run`. Everything runs as the `paylock` user under systemd. Caddy serves the web app and proxies `/api`.

## DNS

| Type | Name | Value |
| --- | --- | --- |
| A | `paylock` | the server's IPv4 address |
| A | `*.paylock` | the server's IPv4 address |
| MX | `in.paylock` | `in.paylock.ml.run` (priority 10) |
| A | `in.paylock` | the server's IPv4 address |

The MX target needs its own A record, which is the last row. Certificates are issued per host over HTTP-01, so ports 80 and 443 must reach the server. The wildcard record only points names at the server; Caddy serves `paylock.ml.run` and `app.paylock.ml.run`.

## First setup

1. Copy `deploy/bootstrap.sh` to the server. For a private repository pick one:
   - Deploy key: `sudo ./bootstrap.sh --deploy-key /root/paylock_deploy_key`
   - Token: `sudo GITHUB_TOKEN=... ./bootstrap.sh --token-env GITHUB_TOKEN`
   - Source tree copied with rsync: `sudo ./bootstrap.sh --from-dir /root/paylock-src`
2. Edit `/etc/paylock/paylock.env`. Start from `deploy/paylock.env.example`; the file is `chmod 600`.
3. Run `sudo /opt/paylock/deploy/deploy.sh`. It restarts the services and waits for `GET /health`.

Bootstrap can be run again. It installs Node, Caddy, bubblewrap, socat, git and sqlite3, creates the user, builds the app, installs the units and Caddyfile, and sets ufw to allow 22, 80, 443 (tcp and udp) and 25.

## Updating

`sudo /opt/paylock/deploy/deploy.sh` (or `--from-dir <path>`): pull, `npm ci`, build, restart, health check.

## Layout

| Path | Contents |
| --- | --- |
| `/opt/paylock` | the code and `apps/web/dist` |
| `/var/lib/paylock/data` | settings, inbox, notifications, `inbound/` mail |
| `/var/lib/paylock/runs` | one folder per run, with its SQLite file |
| `/var/lib/paylock/trueforge` | TrueForge data |
| `/etc/paylock/paylock.env` | secrets and settings |
| `/var/backups/paylock` | nightly backups |

## Services

| Unit | Does | Listens on |
| --- | --- | --- |
| `paylock-trueforge` | agent runtime and its sandbox | 127.0.0.1:8790 |
| `paylock-mcp` | tools the agent calls | 127.0.0.1:8787 |
| `paylock-api` | web app API, inbox poller | 127.0.0.1:8798 |
| `paylock-inbound` | receives forwarded mail | port 25 (capability `CAP_NET_BIND_SERVICE`) |
| `paylock-backup.timer` | nightly backup at about 02:30 | none |

Logs: `journalctl -u paylock-api -f` (same for the others).

## Decisions

- `app.paylock.ml.run` redirects to `paylock.ml.run`. One origin means one certificate, one set of stored sessions and a same-origin `/api` with no CORS.
- The TrueForge UI is not routed by Caddy. Open it through a tunnel: `ssh -L 8790:127.0.0.1:8790 you@server`, then browse to `http://127.0.0.1:8790`. Put real authentication in front of it before it is ever made public.
- Mail goes out through Resend over HTTPS. With `NODE_ENV` or `PAYLOCK_ENV` set to `production`, the API and MCP server refuse to start without `RESEND_API_KEY`, and SMTP is never used.
- The inbound receiver speaks plain SMTP (no STARTTLS yet) and checks neither SPF nor DKIM. The inbox ignores any `Authentication-Results` header in saved mail, since the sender controls it.

## TrueForge sandbox

The local sandbox needs `bubblewrap` and `socat`, and unprivileged user namespaces. Ubuntu 24.04 blocks those by default, so bootstrap installs `/etc/apparmor.d/bwrap-paylock`, which lets `/usr/bin/bwrap` create them. The TrueForge unit leaves out namespace, `/proc` and `/dev` restrictions on purpose. If the sandbox still fails to start, check `dmesg | grep -i apparmor`; the blunt fallback is `sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`. Setting `DAYTONA_API_KEY` uses the hosted sandbox instead.

## Environment variable names

Set in `/etc/paylock/paylock.env` (names only):

- General: `NODE_ENV`, `PAYLOCK_ENV`, `PAYLOCK_PUBLIC_URL`, `PAYLOCK_API_PORT`, `PAYLOCK_MCP_PORT`, `PAYLOCK_DATA_DIR`, `PAYLOCK_RUNS_DIR`, `PAYLOCK_TRUEFORGE_DIR`, `PAYLOCK_MODEL`
- Sign-in: `BETTER_AUTH_SECRET`, `PAYLOCK_ALLOW_SIGNUP`
- Outgoing mail: `RESEND_API_KEY`, `PAYLOCK_MAIL_FROM`, `RESEND_DOMAIN_ID`, `PAYLOCK_NOTIFY_EMAIL`, `SLACK_WEBHOOK_URL`
- Incoming mail: `PAYLOCK_INBOX_SOURCE`, `PAYLOCK_INBOUND_DOMAIN`, `PAYLOCK_INBOUND_PORT`, `PAYLOCK_INBOUND_HOST`, `PAYLOCK_INBOUND_WORKSPACES`, `PAYLOCK_INBOUND_PREFIX`, `PAYLOCK_INBOUND_DIR`, `PAYLOCK_INBOUND_MAX_CONNECTIONS`, `PAYLOCK_INBOUND_MAX_PER_IP`, `PAYLOCK_INBOUND_PER_MINUTE`, `PAYLOCK_INBOX_ADDRESS`, `PAYLOCK_INBOX_POLL_SECONDS`
- TrueForge: `TF_HOST`, `TF_API_KEY`, `DAYTONA_API_KEY`
- Rails and connectors: `PAYLOCK_BANK`, `PAYLOCK_BANK_GBP`, `PAYLOCK_BANK_EUR`, `PAYLOCK_BANK_USD`, `CASHFREE_CLIENT_ID`, `CASHFREE_CLIENT_SECRET`, `WISE_SANDBOX_TOKEN`, `WISE_PROFILE_ID`, `INCREASE_API_KEY`, `AIRWALLEX_CLIENT_ID`, `AIRWALLEX_API_KEY`, `XERO_CLIENT_ID`, `XERO_CLIENT_SECRET`, `XERO_REDIRECT_URI`

## Sign-in

People sign in with a 6-digit email code (Better Auth). Users, sessions and roles are in `$PAYLOCK_DATA_DIR/auth.db`, which `backup.sh` should cover along with the rest of the data dir.

- `BETTER_AUTH_SECRET` is required in production; the API refuses to start without it. Generate it with `openssl rand -base64 32` and keep it. Changing it signs everyone out.
- `PAYLOCK_PUBLIC_URL` is the base URL for cookies and origin checks (`https://paylock.ml.run`). Cookies are `httpOnly`, `secure` and `sameSite=lax`.
- The first person to sign in becomes the owner. After that, sign-in is invite-only: the owner adds people under Settings, People. `PAYLOCK_ALLOW_SIGNUP=1` opens sign-up as clerk for a demo; leave it empty otherwise.
- Sign-in codes are sent through Resend and are exempt from `PAYLOCK_MAIL_ALLOW_DOMAINS`, because they go only to the person signing in.

## Forwarding address

`ap-<workspace>@in.paylock.ml.run`. The workspace names that are accepted come from `PAYLOCK_INBOUND_WORKSPACES`; the prefix from `PAYLOCK_INBOUND_PREFIX` (default `ap-`). Any other recipient or domain is rejected at RCPT. Set `PAYLOCK_INBOX_ADDRESS` to the address the inbox should match (it defaults to the first workspace).

## Checks after setup

- `curl -s http://127.0.0.1:8798/health` returns `ok: true`.
- As root in `/opt/paylock`: `set -a; . /etc/paylock/paylock.env; set +a; npm run mail:test -- you@example.com` sends one mail.
- Send a mail to `ap-main@in.paylock.ml.run` from outside and look for a new `.eml` in `/var/lib/paylock/data/inbound`.

## Backups

`paylock-backup.timer` runs `deploy/backup.sh` every night. Each backup is a folder in `/var/backups/paylock` with the data dir and a `.backup` copy of every SQLite file. Folders older than 7 days are removed. Copy them off the server if you need more than that.
