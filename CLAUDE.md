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
- **The studio grant is `owner:read owner:draft`,** plus `owner:publish` only on a blyg
  with a digest configured `publish: true` (Venkat, 2026-12-19: digests publish
  themselves). Nothing else publishes. `owner:manage` is allowed for hopper membership
  only (Venkat, 2026-12-21; `docs/design.md` § blyg markup to-do). Never use it for anything
  else, and never add private scopes or another publishing job, without Venkat.
- **Rephrasings are generation (#115).** In `auto` mode they are written as `impyrt`
  spans, and are never undisclosed.
- **Autonomous model calls need the daily cost circuit breaker** (exe.dev policy 7),
  from C3 on.

## Venkat's deployment

| Host | VM | Service user | Paths | Keys |
|---|---|---|---|---|
| `coauthor.exe.xyz` (exe.dev, private proxy, tag `blygger`) | created 2026-12-08, 2 vCPU · 8 GB | `coauthor` (no sudo, nologin) | `/srv/coauthor/{app,blyg,data,.env}`, Node at `/opt/node` | Models through the **exe.dev gateway** (`exe-gateway` provider, no key, Shelley credits at 1.10× list) since 2026-12-19; `ANTHROPIC_KEY_BLYGS_VENKATESHRAO` still in `.env` but unused; read-only deploy key for `vgururao/vgr-blyg` at `/srv/coauthor/.ssh/blyg_deploy` |

Deploys before `coauthor upgrade` exists (C7):
`ssh coauthor.exe.xyz 'cd ~/blygger-coauthor && git pull -q && BLYG_REPO=git@github.com:vgururao/vgr-blyg.git bash deploy/provision.sh'`.
This runs as `exedev` from its own checkout, because `/srv/coauthor` is closed to
`exedev`. The script then pulls the service's copy as `coauthor`.

## Tests

- `npm test` (Node's own runner) uses the fake studio (`test/fake-studio.ts`) and
  `FakeProvider`; no network, no model.
- `npm run typecheck` (tsc, `erasableSyntaxOnly`). **No constructor parameter properties**
  (`constructor(private x)`): Node's type stripping, which runs `src/*.ts` directly, refuses
  them at runtime. Declare fields and assign them.
- `npm run test:live`: real Sonnet calls, skipped unless `COAUTHOR_LIVE=1`. Use the dev
  key: `ANTHROPIC_API_KEY="$(grep '^ANTHROPIC_KEY_BLYGGER=' ../../.env.keys | cut -d= -f2-)" npm run test:live`.
- `node_modules` carries `com.dropbox.ignored` (`devops/warnings-node.md`); re-run
  `xattr -w com.dropbox.ignored 1 node_modules` after deleting it.

## Running

- **Local (the `coauthor` command, C6b):** `bin/coauthor` runs `src/cli.ts` on demand and
  exits; no service, no cron or launchd. With `BLYG_FOLDER` set (or `--folder`):
  `coauthor grant` once (loopback consent, client "coauthor (local)"), then
  `coauthor run inbox <entry> [--instructions …]`, `run write --brief PATH`,
  `run copyedit --item ID`, `coauthor inbox`, `coauthor status`, or `coauthor ui` for the
  chat and queue (was `npm run local`, which still works). Local mode reads the folder as
  it is on disk (no `git pull`). State goes to `~/.local/state/coauthor/` (override with
  `COAUTHOR_STATE`). Model calls use `local.models` (Venkat's: `claude-code`, Sonnet), so
  they bill the owner's plan through headless `claude -p`. Exit 0 means a draft exists.
- **Digests (§15):** `digests` in `coauthor.json`. The VM's service runs them on schedule;
  locally, `coauthor run digest --due` from cron or launchd (`coauthor schedule` prints the
  entry), `coauthor run digest --dry-run` to see what a period covers. Chat: `/digest [dry]`.
- **Host:** the service needs `COAUTHOR_PASSWORD_HASH` in `/srv/coauthor/.env`
  (`npm run hash-password`). `provision.sh` now runs `npm ci --omit=dev`.

## Layout

`src/cli.ts` the local `coauthor` command; `src/server.ts` routes and `serve()`; `src/auth.ts` sessions; `src/coauthor.ts` runtime and chat;
`src/tickets.ts` queue and worker; `src/jobs.ts` the `write` and `copyedit` templates and
their structure checks; `src/digest.ts` scheduled digests (lookup, quotes, words, check) and `src/schedule.ts` their times; `src/inbox.ts` the `inbox` job (pull, polish, number/media/comment
checks, image upload); `src/context.ts` the system prompt layers; `src/blyg.ts` the studio
API; `src/model.ts` providers and the cost breaker; `prompts/` the reference instructions
(rules, syntax, chat, `jobs/*.md`), which update with the agent.
