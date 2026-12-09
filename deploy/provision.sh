#!/usr/bin/env bash
# Provision a coauthor host. Idempotent: run it again after any change.
#
# Run as a sudo-capable user on the host (on exe.dev, `exedev`):
#   BLYG_REPO=git@github.com:<owner>/<blyg-folder>.git bash deploy/provision.sh
#
# What it does (docs/design.md §2, §10):
#   - a system user `coauthor` with no sudo and no login shell, owning /srv/coauthor
#   - Node from nodejs.org at a pinned version, checksum-verified, in /opt/node
#   - the agent cloned over HTTPS (public, no credential) into /srv/coauthor/app
#   - a read-only deploy key for the private blyg folder; prints its public half
#     the first time, to be added to that repository as a read-only deploy key
#   - the blyg folder cloned into /srv/coauthor/blyg once the key is accepted
#   - the systemd service and the daily isolation check
# Secrets are never written by this script. Put them in /srv/coauthor/.env by hand
# (chmod 600, owner coauthor).
set -euo pipefail

NODE_VERSION="${NODE_VERSION:-24.21.0}"
APP_REPO="${APP_REPO:-https://github.com/blygger/blygger-coauthor.git}"
BLYG_REPO="${BLYG_REPO:-}"
ROOT=/srv/coauthor

as_coauthor() { sudo -u coauthor -H "$@"; }
# /srv/coauthor is closed to the provisioning user, so every test of a path in it runs
# under sudo.

# 1. The service user.
if ! id coauthor >/dev/null 2>&1; then
  sudo useradd --system --create-home --home-dir "$ROOT" --shell /usr/sbin/nologin coauthor
fi
sudo chmod 750 "$ROOT"
sudo install -d -o coauthor -g coauthor -m 700 "$ROOT/.ssh" "$ROOT/data"

# 2. Node, pinned and verified.
if [ "$(/opt/node/bin/node --version 2>/dev/null || true)" != "v$NODE_VERSION" ]; then
  arch="$(uname -m)"; case "$arch" in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; esac
  tarball="node-v$NODE_VERSION-linux-$arch.tar.xz"
  tmp="$(mktemp -d)"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/$tarball" -o "$tmp/$tarball"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  (cd "$tmp" && grep " $tarball\$" SHASUMS256.txt | sha256sum -c -)
  sudo rm -rf /opt/node && sudo mkdir -p /opt/node
  sudo tar -xJf "$tmp/$tarball" -C /opt/node --strip-components=1
  rm -rf "$tmp"
fi
/opt/node/bin/node --version

# 3. The agent, public, over HTTPS.
if ! sudo test -d "$ROOT/app/.git"; then
  as_coauthor git clone --quiet "$APP_REPO" "$ROOT/app"
else
  as_coauthor git -C "$ROOT/app" pull --quiet --ff-only
fi
# Runtime dependencies only (the Anthropic SDK), exactly as locked; dev tools stay off the host.
as_coauthor env PATH="/opt/node/bin:$PATH" npm ci --omit=dev --no-audit --no-fund --prefix "$ROOT/app"

# 4. The blyg folder's read-only deploy key.
key="$ROOT/.ssh/blyg_deploy"
if ! sudo test -f "$key"; then
  as_coauthor ssh-keygen -q -t ed25519 -N '' -C "coauthor@$(hostname) blyg folder, read-only" -f "$key"
fi
as_coauthor tee "$ROOT/.ssh/config" >/dev/null <<EOF
Host github-blyg
  HostName github.com
  User git
  IdentityFile $key
  IdentitiesOnly yes
  StrictHostKeyChecking accept-new
EOF
sudo chmod 600 "$ROOT/.ssh/config"

if [ -n "$BLYG_REPO" ]; then
  alias_url="${BLYG_REPO/git@github.com:/github-blyg:}"
  if ! sudo test -d "$ROOT/blyg/.git"; then
    if ! as_coauthor git clone --quiet "$alias_url" "$ROOT/blyg"; then
      echo "Add this public key to $BLYG_REPO as a READ-ONLY deploy key, then run again:"
      sudo cat "$key.pub"
      exit 2
    fi
  else
    as_coauthor git -C "$ROOT/blyg" pull --quiet --ff-only
  fi
else
  echo "BLYG_REPO not set: skipping the blyg folder. Its deploy key is:"
  sudo cat "$key.pub"
fi

# 5. The environment file: created empty if absent, never overwritten.
if ! sudo test -f "$ROOT/.env"; then
  sudo install -o coauthor -g coauthor -m 600 /dev/null "$ROOT/.env"
fi

# 6. systemd: the service and the daily isolation check.
sudo install -m 644 "$ROOT/app/deploy/coauthor.service" /etc/systemd/system/coauthor.service
sudo install -m 644 "$ROOT/app/deploy/coauthor-isolation.service" /etc/systemd/system/coauthor-isolation.service
sudo install -m 644 "$ROOT/app/deploy/coauthor-isolation.timer" /etc/systemd/system/coauthor-isolation.timer
sudo install -m 755 "$ROOT/app/deploy/isolation-check.sh" /usr/local/sbin/coauthor-isolation-check
sudo systemctl daemon-reload
sudo systemctl enable --now coauthor.service coauthor-isolation.timer
sudo systemctl restart coauthor.service
systemctl --no-pager --lines=0 status coauthor.service
