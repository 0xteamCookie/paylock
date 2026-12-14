#!/usr/bin/env bash
# Update and restart Paylock. Run as root (or with sudo) on the server.
#   deploy.sh                       pull, install, build, restart, check
#   deploy.sh --from-dir <path>     use a source tree instead of git pull
set -euo pipefail

APP=/opt/paylock
LIB=/var/lib/paylock
FROM_DIR=""
[ "${1:-}" = "--from-dir" ] && FROM_DIR=${2:?path needed}
[ "$(id -u)" = 0 ] || { echo "Run as root." >&2; exit 1; }
as_paylock() { runuser -u paylock -- "$@"; }

if [ -n "$FROM_DIR" ]; then
  rsync -a --delete --exclude .git --exclude node_modules --exclude .env --exclude data --exclude .runs --exclude .trueforge --exclude uploads --exclude 'apps/web/dist' "$FROM_DIR"/ "$APP"/
  chown -R paylock:paylock "$APP"
else
  as_paylock env HOME="$LIB" git -C "$APP" pull --ff-only
fi

as_paylock bash -c "cd $APP && HOME=$LIB npm ci --no-audit --no-fund && npm run build -w @paylock/web"

for u in "$APP"/deploy/systemd/*; do install -m 644 "$u" /etc/systemd/system/; done
install -m 644 "$APP/deploy/Caddyfile" /etc/caddy/Caddyfile
chmod +x "$APP"/deploy/*.sh
systemctl daemon-reload
runuser -u caddy -- caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
systemctl reload-or-restart caddy
systemctl restart paylock-trueforge paylock-mcp paylock-api paylock-inbound

port=$(grep -E '^PAYLOCK_API_PORT=' /etc/paylock/paylock.env | tail -1 | cut -d= -f2)
port=${port:-8798}
for _ in $(seq 1 60); do
  if body=$(curl -fsS --max-time 3 "http://127.0.0.1:$port/health" 2>/dev/null); then
    echo "healthy: $body"
    systemctl --no-pager --lines=0 status paylock-trueforge paylock-mcp paylock-api paylock-inbound | grep -E 'Active:|●' || true
    exit 0
  fi
  sleep 3
done
echo "Health check failed. Look at: journalctl -u paylock-api -u paylock-mcp -u paylock-trueforge -n 80" >&2
exit 1
