#!/usr/bin/env bash
# The host must not hold any account-scoped credential (Code/devops/warnings-exe.md,
# policy 6). Tests the property, not the presence of key files. Exits non-zero, and so
# fails its systemd unit, on any finding.
set -uo pipefail
fail=0
note() { echo "FAIL: $*"; fail=1; }

for user in coauthor exedev; do
  id "$user" >/dev/null 2>&1 || continue
  # No exe.dev account key: the lobby must refuse every local user.
  if sudo -u "$user" -H ssh -o BatchMode=yes -o ConnectTimeout=10 \
       -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null \
       exe.dev whoami >/dev/null 2>&1; then
    note "$user can reach the exe.dev lobby (account-scoped key on this host)"
  fi
  # No logged-in GitHub CLI.
  if command -v gh >/dev/null 2>&1 && sudo -u "$user" -H gh auth status >/dev/null 2>&1; then
    note "$user has an authenticated gh (account-scoped GitHub credential)"
  fi
done

# The blyg folder key is a deploy key: GitHub greets it with a repository, not a user.
key=/srv/coauthor/.ssh/blyg_deploy
if [ -f "$key" ]; then
  greeting="$(sudo -u coauthor -H ssh -T -o BatchMode=yes -o ConnectTimeout=10 github-blyg 2>&1 || true)"
  case "$greeting" in
    *"Hi "*/*"!"*) : ;;                       # "Hi owner/repo!" — a deploy key
    *"Hi "*"!"*) note "blyg key authenticates as a GitHub user: $greeting" ;;
    *) echo "note: blyg key not accepted yet ($greeting)" ;;
  esac
fi

[ "$fail" -eq 0 ] && echo "isolation: ok"
exit "$fail"
