# blygger-coauthor — project instructions

> Environment rules, keys and safety policies: [`Code/CLAUDE.md`](../../CLAUDE.md), and
> `Code/devops/warnings-exe.md` for the host. Session ritual and the single DEVLOG for the
> blygger repositories live in [`../blygger-spec/CLAUDE.md`](../blygger-spec/CLAUDE.md).

The reference writer/editor agent for a blyg: public, under the `blygger` GitHub org, a
dependent subproject of the studio (never shipped with it; each release declares
`blygger.minStudio`). **The design is [`docs/design.md`](docs/design.md)**: read it before
changing anything. The build order is its §12.

## Rules that are easy to break

- **No owner data in this repository.** Voice, style, configuration and materials live in
  the owner's blyg folder (Venkat's: `Publishing/vgr-blyg/`, private repo
  `vgururao/vgr-blyg`). Credentials live on the host's `/srv/coauthor/.env` and in
  `Code/.env.keys`, never in git.
- **The agent never writes to the blyg folder.** Its deploy key is read-only, and the CLI
  brings reports back.
- **The studio grant is `owner:read owner:draft`.** Never add publish, manage or private
  scopes without Venkat.
- **Rephrasings are generation (#115).** In `auto` mode they are written as `impyrt`
  spans, and are never undisclosed.
- **Autonomous model calls need the daily cost circuit breaker** (exe.dev policy 7),
  from C3 on.

## Venkat's deployment

| Host | VM | Service user | Paths | Keys |
|---|---|---|---|---|
| `coauthor.exe.xyz` (exe.dev, private proxy, tag `blygger`) | created 2026-12-08, 2 vCPU · 8 GB | `coauthor` (no sudo, nologin) | `/srv/coauthor/{app,blyg,data,.env}`, Node at `/opt/node` | `ANTHROPIC_KEY_BLYGS_VENKATESHRAO` in `.env`; read-only deploy key for `vgururao/vgr-blyg` at `/srv/coauthor/.ssh/blyg_deploy` |

Deploys before `coauthor upgrade` exists (C7):
`ssh coauthor.exe.xyz 'cd ~/blygger-coauthor && git pull -q && BLYG_REPO=git@github.com:vgururao/vgr-blyg.git bash deploy/provision.sh'`.
This runs as `exedev` from its own checkout, because `/srv/coauthor` is closed to
`exedev`. The script then pulls the service's copy as `coauthor`.

## Tests

`npm test` (Node's own runner). No dependencies yet. When the first one arrives, run
`xattr -w com.dropbox.ignored 1 node_modules` (`devops/warnings-node.md`).
