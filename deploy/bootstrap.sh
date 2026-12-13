#!/usr/bin/env bash
# Idempotent setup of a fresh Ubuntu 24.04 server for Paylock. Run as root. Safe to run again.
#
#   sudo ./bootstrap.sh --deploy-key /root/paylock_deploy_key        (git over SSH with a read-only deploy key)
#   sudo GITHUB_TOKEN=... ./bootstrap.sh --token-env GITHUB_TOKEN     (git over HTTPS with a token)
#   sudo ./bootstrap.sh --from-dir /root/paylock-src                  (copy a source tree, no git)
#
# Other options: --repo <url>  --branch <name>  --node-major <n>
set -euo pipefail

REPO_SSH=git@github.com:0xteamCookie/paylock.git
REPO_HTTPS=https://github.com/0xteamCookie/paylock.git
BRANCH=main
NODE_MAJOR=26
APP=/opt/paylock
LIB=/var/lib/paylock
ETC=/etc/paylock
DEPLOY_KEY="" TOKEN_ENV="" FROM_DIR="" REPO=""

while [ $# -gt 0 ]; do
  case "$1" in
    --deploy-key) DEPLOY_KEY=$2; shift 2 ;;
    --token-env) TOKEN_ENV=$2; shift 2 ;;
    --from-dir) FROM_DIR=$2; shift 2 ;;
    --repo) REPO=$2; shift 2 ;;
    --branch) BRANCH=$2; shift 2 ;;
    --node-major) NODE_MAJOR=$2; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

[ "$(id -u)" = 0 ] || { echo "Run as root." >&2; exit 1; }
. /etc/os-release
[ "${ID:-}" = ubuntu ] && [ "${VERSION_ID:-}" = 24.04 ] || echo "Warning: written for Ubuntu 24.04, this is ${PRETTY_NAME:-unknown}." >&2
if [ -z "$FROM_DIR" ] && [ -z "$DEPLOY_KEY" ] && [ -z "$TOKEN_ENV" ] && [ ! -d "$APP/.git" ]; then
  echo "Give one of --deploy-key, --token-env or --from-dir (the repository is private)." >&2; exit 2
fi
as_paylock() { runuser -u paylock -- "$@"; }
log() { printf '\n== %s\n' "$*"; }

log "Packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y --no-install-recommends ca-certificates curl gnupg git sqlite3 bubblewrap socat ufw rsync debian-keyring debian-archive-keyring apt-transport-https build-essential python3

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" != "$NODE_MAJOR" ]; then
  log "Node $NODE_MAJOR"
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
  apt-get install -y nodejs
fi

if ! command -v caddy >/dev/null; then
  log "Caddy"
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt >/etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
fi

log "User and folders"
id paylock >/dev/null 2>&1 || useradd --system --home-dir "$LIB" --shell /usr/sbin/nologin --user-group paylock
install -d -o paylock -g paylock -m 750 "$LIB" "$LIB/data" "$LIB/runs" "$LIB/trueforge"
install -d -o paylock -g paylock -m 700 /var/backups/paylock
install -d -o root -g root -m 755 "$ETC"
install -d -o paylock -g paylock -m 755 "$APP"
install -d -o caddy -g caddy -m 755 /var/log/caddy 2>/dev/null || true

log "Source"
if [ -n "$FROM_DIR" ]; then
  rsync -a --delete --exclude .git --exclude node_modules --exclude .env --exclude data --exclude .runs --exclude .trueforge --exclude uploads --exclude 'apps/web/dist' "$FROM_DIR"/ "$APP"/
  chown -R paylock:paylock "$APP"
else
  if [ -n "$DEPLOY_KEY" ]; then
    install -o paylock -g paylock -m 600 "$DEPLOY_KEY" "$ETC/deploy_key"
    ssh-keyscan -t ed25519,rsa github.com >"$ETC/known_hosts" 2>/dev/null
    chmod 644 "$ETC/known_hosts"
    REPO=${REPO:-$REPO_SSH}
    SSHCMD="ssh -i $ETC/deploy_key -o IdentitiesOnly=yes -o UserKnownHostsFile=$ETC/known_hosts -o StrictHostKeyChecking=yes"
  elif [ -n "$TOKEN_ENV" ]; then
    [ -n "${!TOKEN_ENV:-}" ] || { echo "Environment variable $TOKEN_ENV is empty." >&2; exit 2; }
    REPO=${REPO:-$REPO_HTTPS}
    umask 077
    printf 'https://x-access-token:%s@github.com\n' "${!TOKEN_ENV}" >"$ETC/git-credentials"
    chown paylock:paylock "$ETC/git-credentials"
  fi
  if [ ! -d "$APP/.git" ]; then
    as_paylock env HOME="$LIB" GIT_SSH_COMMAND="${SSHCMD:-ssh}" git -c credential.helper="store --file=$ETC/git-credentials" clone --branch "$BRANCH" "${REPO:?}" "$LIB/clone.tmp"
    rsync -a "$LIB/clone.tmp"/ "$APP"/
    rm -rf "$LIB/clone.tmp"
  fi
  [ -n "${SSHCMD:-}" ] && as_paylock git -C "$APP" config core.sshCommand "$SSHCMD"
  [ -n "$TOKEN_ENV" ] && as_paylock git -C "$APP" config credential.helper "store --file=$ETC/git-credentials"
  as_paylock git -C "$APP" config safe.directory "$APP" || true
  as_paylock git -C "$APP" fetch origin "$BRANCH"
  as_paylock git -C "$APP" checkout "$BRANCH"
  as_paylock git -C "$APP" merge --ff-only "origin/$BRANCH"
fi
install -d -o paylock -g paylock -m 755 "$APP/uploads"
chmod 755 "$APP"

log "Install and build"
as_paylock bash -c "cd $APP && HOME=$LIB npm ci --no-audit --no-fund && npm run build -w @paylock/web"

log "Environment file"
if [ ! -f "$ETC/paylock.env" ]; then
  install -o root -g root -m 600 "$APP/deploy/paylock.env.example" "$ETC/paylock.env"
  echo "Created $ETC/paylock.env from the example. Fill it in before starting the services."
fi
chmod 600 "$ETC/paylock.env"

log "bubblewrap under AppArmor"
# Ubuntu 24.04 blocks unprivileged user namespaces; TrueForge's sandbox needs them for /usr/bin/bwrap.
if [ -d /etc/apparmor.d ]; then
  cat >/etc/apparmor.d/bwrap-paylock <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>

profile bwrap-paylock /usr/bin/bwrap flags=(unconfined) {
  userns,
}
PROFILE
  apparmor_parser -r /etc/apparmor.d/bwrap-paylock 2>/dev/null || echo "Could not load the bwrap AppArmor profile; see deploy/README.md." >&2
fi

log "systemd units"
for u in "$APP"/deploy/systemd/*; do install -m 644 "$u" /etc/systemd/system/; done
chmod +x "$APP"/deploy/*.sh
systemctl daemon-reload
systemctl enable paylock-trueforge paylock-mcp paylock-api paylock-inbound paylock-backup.timer
systemctl start paylock-backup.timer

log "Caddy"
install -m 644 "$APP/deploy/Caddyfile" /etc/caddy/Caddyfile
runuser -u caddy -- caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl enable caddy
systemctl reload-or-restart caddy

log "Firewall"
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw allow 25/tcp
ufw --force enable

if ss -ltn 'sport = :25' | grep -q ':25 '; then echo "Warning: something already listens on port 25." >&2; fi

cat <<MSG

Done. Next:
  1. Edit $ETC/paylock.env (names are in deploy/paylock.env.example).
  2. Run $APP/deploy/deploy.sh to start the services and check health.
MSG
