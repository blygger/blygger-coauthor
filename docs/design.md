# Coauthor: a writer/editor agent for a blyg (design, draft)

Session 97, 2026-12-08, Opus 5.5 with Venkat. **Status: C0 and C1 built; a first chat
interface and the two template jobs built in session 98 (§13).** Every decision is
answered (§11). C0 started 2026-12-08 (§12). This file moved here from `blygger-spec/docs/coauthor-agent-plan.md` at C0.

Coauthor drafts and copyedits for a blyg through the studio's own OAuth. It runs on a
persistent machine, and other agents can hand it work: the robotics project sending notes
and a video, Venkat asking for a post, a copyedit pass on an existing item. It writes under
the owner's name until multi-author ships. After that, what it wrote can be credited to it.

**Two halves, kept apart (D1).**
- The **agent** is public reference code under the blygger org, and anyone can run it.
- The **blyg folder** is the owner's own private repository: voice, configuration,
  materials and job records. Venkat's is `Publishing/vgr-blyg/`.

The split is the recommended pattern for every operator (§3).

## 1. What already settles most of this

No new protocol is needed. Every hard question is already ruled:

- **#38, #39.** The protocol never asks who acted. An agent at the studio is a
  third-party tool holding a scoped token. #39's reference agent is this contract:
  - write: #31's tokens
  - read: the state plane plus a read scope
  - signals: polling, not webhooks
  - provenance: `generated[]`

  Its intelligence is pluggable. Here, the intelligence (model, voice, house style) is
  what the blyg folder plugs in. The reference code stays the contract and the harness,
  as #39 wanted.
- **tn-6 §5.6 item 2: the token scope decides the byline.**
  - A draft-only token means a human approves and publishes. The item carries **the
    human's byline and one `generated[]` span naming the model**. That is "under my name,
    for now", and it is honest as ruled.
  - A publish-scope token means the agent's own byline with `operator`. That is the M5
    future.
- **#66(b), the official blyg.** The accountable human who commissioned and approved the
  text is the byline, with a whole-item generated span. Same pattern, already in use.
- **#115 (row 145): corrections are not generation.** A proofread fix the author accepts
  publishes undisclosed. A pass that rephrases is generation. The copyedit job is built on
  this line (§6.2).
- **#37.** Text generated elsewhere reaches the studio as `[TK]impyrt <model>=…[/TK]`.
  Publishing strips the marker and emits the `generated[]` span. Since contract 7.0.0, a
  client cannot send `provenance` itself.
- **tn-6 §5.6 item 4.** No pin or withdraw for agent tokens by default.

## 2. Shape

```
owner's machines (online or not)          rendezvous             persistent host (VM or desktop)
────────────────────────────────          ──────────             ──────────────────────────────
Publishing/vgr-blyg/ (git, Dropbox) ──push──▶  GitHub  ──pull (read-only deploy key)──▶  coauthor service
  config, voice/, inbox/, jobs/              (private)                                     │
coauthor CLI ── materials, job calls, reports over HTTPS ──────────────────────────────▶ jobs, MCP, REST
other agents (robotics…) ── MCP / REST, or drop into inbox/ ───────────────────────────▶ │
                                                                                           ▼
                                                                       studio REST {mount}/api
                                                                       OAuth: owner:read + owner:draft
```

- **The agent host** runs one Node service under systemd. For Venkat this is an exe.dev
  VM named `coauthor`, per the exe.dev policy. Any always-on machine works, a desktop
  included.
- **The blyg folder** lives on the owner's machines and may be offline. A git remote is
  the meeting point, so the agent never depends on the laptop being up.
- **The agent never writes to the blyg folder.** Its deploy key is read-only, and job
  reports come back through the CLI (§3.3). A prompt-injected job therefore cannot edit
  the voice or configuration that later jobs trust.

## 3. The pattern: a blyg folder plus an agent host

### 3.1 The blyg folder (`Publishing/vgr-blyg/`, private repo `vgururao/vgr-blyg`)

```
vgr-blyg/
  coauthor.json       blygs (node URLs, mounts), agent host URL, models (§5), notifications
  voice/voice.md      the author's voice: diction, what never to say, openings and closings
  blygs/<name>/       one folder per blyg coauthor writes for (§3.5):
    house.md          that blyg's house style: spelling, vocabulary, conventions
    examples/         optional pinned exemplar item ids, beside live retrieval (§7)
  inbox/<slug>/       work dropped by the owner or other agents: brief.md plus small materials
  jobs/<job-id>.md    reports pulled back by the CLI: what was done, draft link, ledger lines
  .gitignore          large media (video, audio) and .env
  .env                gitignored: the local CLI's caller token only
```

- **Credentials never enter git.**
  - `coauthor.json` names keys by pointer: a registry plus a key name.
  - The values live in the agent host's `.env` (`chmod 600`) and in `Code/.env.keys`.
  - The studio OAuth grant belongs to the agent and lives only on the host.
  - The folder's own `.env` holds the one caller token the local CLI uses. It is
    gitignored. (Policy changed 2026-12-24: it no longer needs the Dropbox ignore;
    Dropbox sync is an accepted risk, security policy Rule 6.)
- **Other agents** have two ways in:
  - call the agent directly (§8)
  - when they work on the same machine and the host is unreachable, write
    `inbox/<slug>/brief.md` and their materials. The robotics project would do this from
    `phyint/`.
- **Large materials** (video, audio) never go into git. The CLI uploads them to the host
  when it is online, and until then they wait in `inbox/`.
- **This folder becomes the home of Venkat's personal blyg deployment** when there is
  one, as `Code/CLAUDE.md` anticipates for `Publishing/`.

### 3.2 The reference agent (`blygger/blygger-coauthor`, public)

- **Contents:** the harness, job kinds, prompt templates, the studio client, provider
  adapters, the MCP and REST interface, the CLI, the systemd unit and a provisioning
  script.
- **No owner data.** It reads the blyg folder's path from its environment.
- **Always the latest design** (Venkat's requirement, D8):
  - **Code.** The host tracks the reference repository's releases. A daily systemd
    timer runs `coauthor upgrade` (D9): it fetches the newest release tag, installs,
    runs the checks, and restarts only if they pass. Otherwise it stays on the running
    version and reports the failure on Telegram. It never upgrades in the middle of a
    job. Owner data is in another repository, so an upgrade never conflicts with it.
    This upgrades the agent's code only. OS security patches are Ubuntu's own
    unattended-upgrades and are not the agent's business.
  - **Job-kind instructions** (what a copyedit is, the #115 line, the `impyrt` wrapping)
    are reference files in the agent repository and update with it. The blyg folder's
    `voice/` and `style/` layer on top, never replacing them.
  - **The studio contract.** `blygger-coauthor` is a dependent subproject of the
    studio, never shipped with it. Each coauthor release declares the **minimum studio
    version** it needs, as `minStudio` in its package metadata and in its release notes,
    and depends on `@blygger/sdk` through a matching version range. At the start of
    each job the agent reads the node's `GET /capabilities` and version. If the node is
    below `minStudio`, it refuses with a message naming both versions rather than
    guessing. A newer studio does not break it.
  - **The repository** is a fifth blygger org repository beside spec, studio, org and
    com. The ROADMAP gains an area `coauthor` when the repository exists.
- **The design itself** is this document. It moves into the agent repository's `docs/` at
  C0, and becomes `tn-5` after it runs (#39).

### 3.3 The local CLI (`coauthor`)

The CLI is part of the reference package and runs on the owner's machines:

- `coauthor submit <inbox/slug>` uploads the brief and materials and returns a job id.
- `coauthor sync` does three things:
  - submits anything new in `inbox/`
  - pulls finished reports into `jobs/`
  - commits and pushes the folder
- `coauthor status`, `coauthor revise <job> "…"` and `coauthor grant` (§4) cover the rest.

### 3.4 Two ways to run: a host service, or one-shot on the owner's machine

The job code is a library. Two entry points call the same jobs, the same studio client
and the same rules (Venkat, session 97):

- **Host mode** (`coauthor serve`, systemd on a VM or desktop). It is always on, takes jobs
  from other agents over MCP and REST, reads the blyg folder through git, and holds its
  grant on the host. This is Venkat's `coauthor.exe.xyz`.
- **Local mode** (the `coauthor` shell command). There is no service and no VM: invoked
  on demand on the owner's own machine, it runs to completion and exits.
  - It reads the blyg folder straight from its local path, with no git pull.
  - It needs no MCP or REST server. The caller is the owner, a script or an agent on the
    same machine.
  - **Its grant is separate:** its own client registration (`coauthor (local)`), with a
    loopback callback, `http://127.0.0.1:8765/oauth/callback`. The studio's provider
    allows `http:` only on loopback hosts. `coauthor grant --local` opens the consent
    page and listens on that port only for the duration of the flow.
  - **Its tokens live outside Dropbox,** in `~/.local/state/coauthor/` (mode 600), never
    in the blyg folder.
  - **Its model calls go through headless Claude Code** on the owner's own plan (the
    `claude-code` provider, §5; Venkat, session 97). That is the default in local mode,
    and it is refused in host mode, because it rests on an account login, which the
    exe.dev policy keeps off VMs (D2's reason).
  - **First user:** the release posts on blyg.blygger.org (§6.6), invoked by the release
    script on Venkat's machine.

**The command line.** One shell command, `coauthor`:

```
coauthor                                  open the local web UI (once it exists); until then, status and help
coauthor ui [--port N]                    the same, explicitly
coauthor run write --blyg NAME --brief PATH [--materials DIR] [--json]
coauthor run copyedit --blyg NAME --item ID [--mode suggest|auto] [--json]
coauthor run revise --blyg NAME --item ID [--note TEXT] [--json]
coauthor grant --local --blyg NAME        consent flow over a loopback callback
coauthor status [--blyg NAME]             grants, deadlines, studio versions
coauthor submit … / sync                  hand work to a host instead (C2)
```

- `run` prints the draft link and a short report, or JSON with `--json` for scripts.
- Its exit status tells a script whether a draft exists: 0 means a draft was written,
  non-zero means it was not (no grant, studio too old, model refusal, a dirty working
  copy).

**The local web UI.** When a GUI exists, `coauthor` with no arguments serves it from the
same app code as the host, but locally:
- bound to `127.0.0.1` on a free port;
- the command opens the browser at `http://127.0.0.1:<port>/#t=<one-time token>`, and the
  token becomes a session cookie on first load (the Jupyter pattern);
- the `Host` header must be `127.0.0.1` or `localhost`, which defeats DNS rebinding;
- every state-changing request checks `Origin`;
- it exits after an idle period or on Ctrl-C.

So no other local process or web page can drive it without the token. The GUI itself is
not scheduled yet. The command and the security shape are fixed now so it can arrive
without changing how coauthor is invoked.

**Packaging.** Node refuses type stripping for files under `node_modules`, so the
installed `coauthor` command must be compiled JavaScript. C6b adds a build step: `tsc`
to `dist/`, with `bin` pointing there. Development keeps running `src/*.ts` directly.

Each blyg's grant belongs to one mode on one machine. Two machines mean two
registrations, and each shows up separately in the studio's Client access list.

### 3.5 One coauthor, many blygs

A coauthor may write for several blygs, as a human author writes for several venues,
each with its own style and conventions (Venkat, session 97). Owners can differ:
Venkat's blyg, the Protocol Institute's, the official one. The model is the one an author
already lives by: **one voice per byline, one house style per venue, and nothing private
carried from one venue to another.**

**Each blyg is a venue,** listed in `coauthor.json` under `blygs[]`, each with:
- its own **grant**, from that blyg's owner, through that blyg's studio. It is revoked
  there, and its deadline is shown and warned about separately.
- its own **house style and examples**, in `blygs/<name>/house.md` and
  `blygs/<name>/examples/` in the blyg folder (or `folder`).
- a **voice**: whose voice the drafts are in. That is the byline's, and while the
  agent writes under someone's name it is that person's voice. The default is
  `voice/voice.md`. A blyg where coauthor writes under another person's name points
  `voice` at that person's file.
- a **byline**: `owner` (draft-only grant, the owner's name and a generated span; tn-6
  §5.6) until multi-author M5, when a blyg may say `agent`. Bylines are chosen per blyg,
  so coauthor can sign its own name on one blyg and ghostwrite on another.

**Conventions layer from general to specific:**
1. the reference job instructions (this repository): the rules, including #115 and
   `impyrt`;
2. the voice;
3. the venue's house style and examples;
4. the job's brief.

A later layer refines an earlier one, but no layer can switch off a reference rule.
House style can ask for shorter paragraphs; it cannot ask for undisclosed rewording.

**Venues do not leak into each other.**
- A job names exactly one blyg. With one configured, the name may be left out
  (`chooseBlyg`).
- A job reads only that blyg's API, its own folder and the shared voice.
- Retrieved examples come only from that blyg.
- A private draft read on one blyg never reaches a draft on another. Material from
  another blyg enters only as its public text, by the same `[[id]]` and `![[id]]` any
  author uses: a quote, a link, a disclosed source.
- The ledger is keyed by blyg.
- A blyg whose grant has lapsed stops its own jobs, not the others'.

**Pages and calls always say which blyg.**
- The connections page (`/`) lists each blyg by its manifest title and address, with its
  own state and action.
- Every consent outcome names its blyg.
- With more than one blyg configured, `submit_job` and `coauthor run` require `blyg`.
- The studio's login and consent pages name the blyg too (studio 0.78.1, PR 227).

**Later, not now:** a blyg could publish its own house rules for agents, for example as a
studio setting readable under `owner:read`. Then a venue's conventions would come from the
venue itself rather than the operator's folder. That is a studio and RFC question for
when a second operator's agent writes for someone else's blyg.

## 4. Authorization to the blyg

- **REST, not MCP, toward the studio.** The SDK is typed, media upload is multipart, and
  an MCP grant cannot call REST anyway. The resource is
  `https://venkateshrao.com/blyg/api`, requested explicitly as `client-access.md` requires.
- **Grant.** OAuth authorization code with S256 PKCE.
  - The agent registers as a client named `coauthor` through
    `{mount}/studio/auth/oauth2/register`.
  - Its callback is `https://coauthor.exe.xyz/oauth/callback`, which stays behind the
    exe.dev login.
  - `coauthor grant` opens the consent page on the owner's studio. The password is only
    ever typed there (#31, #52 invariant 1).
- **Scopes: `owner:read` and `owner:draft`, nothing else.**
  - No `owner:publish`: the owner publishes, which also keeps the byline theirs.
  - No `owner:manage`.
  - No `owner:private` (D4). Private items stay invisible to the agent, as the studio
    guarantees.
- **The 30-day ceiling.** A grant ends no later than 30 days after the owner session that
  approved it, and refreshing cannot extend it. The clock starts at that session's
  **sign-in**, not at the consent (`grantReference` in the studio's `src/oauth.ts`), so
  consent from a fresh login to get the full 30 days. The access token carries the real
  deadline as `grantExpires`, and `/oauth/status` reports it. The agent sends a Telegram warning 5 days
  ahead (D5). On expiry, jobs queue and wait; nothing fails silently.
- **One grant per blyg.** For v1 that is venkateshrao only (D3).

## 5. Models: provider-neutral, Sonnet by default

- **Configuration.** `coauthor.json` maps each function to a provider, a model and a key
  pointer, in the shape of the studio's `models.json`:

  ```json
  "models": {
    "write":    { "provider": "anthropic", "model": "claude-sonnet-5-5", "key": "ANTHROPIC_KEY_BLYGS_VENKATESHRAO" },
    "copyedit": { "provider": "anthropic", "model": "claude-sonnet-5-5", "key": "ANTHROPIC_KEY_BLYGS_VENKATESHRAO" },
    "vision":   { "provider": "anthropic", "model": "claude-sonnet-5-5", "key": "ANTHROPIC_KEY_BLYGS_VENKATESHRAO" }
  }
  ```

- **Adapters.**
  - `anthropic` uses the official `@anthropic-ai/sdk` with adaptive thinking, streaming,
    and the server-side refusal fallback (`fallbacks: "default"`) for Sonnet 5.5.
  - `openai` uses the official OpenAI SDK, added when a key is configured.
  - Any other provider is one adapter file behind one interface: messages in, text and
    tool calls out, images accepted.
  - The model each job used goes into `[TK]impyrt <model>=…[/TK]`, so the disclosure is
    right whichever provider wrote the text.
- **Workflow first, not an open-ended agent.** A job is a code-orchestrated pipeline of a
  few model calls: gather, outline, draft, self-check. A tool loop runs only inside the
  gather step (search the blyg, read items). This:
  - keeps providers interchangeable, since there is little tool-calling behaviour to port
  - keeps cost predictable
  - keeps every studio write in deterministic code, not in model tool calls
- **Venkat's key** is `ANTHROPIC_KEY_BLYGS_VENKATESHRAO`, the personal blyg key the
  venkateshrao Worker already uses (D2). Under the one-key-per-org rule for blygs, it is
  the personal org's key, so the VM is a new deployment location, not an exception. At C0
  the VM joins its row in `devops/warnings-keys.md` ("rotate all together"). Other
  operators may use any key.
- **The `claude-code` provider (local mode only)** runs one headless Claude Code call per
  model step: `claude -p --output-format json --model <m> --tools "" --strict-mcp-config
  --no-session-persistence --system-prompt <the job's prompt>`, with the material on
  stdin. The details that matter:
  - **No tools and no MCP servers.** The model only writes text. Every studio read and
    write stays in coauthor's code, as in host mode, so a prompt injection has nothing
    to act with.
  - **Not `--bare`.** Bare mode reads only `ANTHROPIC_API_KEY` and never the owner's
    login, which defeats the purpose.
  - **`ANTHROPIC_API_KEY` is removed from the child's environment**, so the call bills
    the owner's plan and not a stray key.
  - **It runs in an empty temporary working directory**, so no project's `CLAUDE.md` is
    picked up. The owner's user-level settings and hooks still apply. That is a known
    leak of local configuration into the call, accepted for now, and the reason the job
    prompt is a full `--system-prompt`, not an append.
  - **The model named in `impyrt`** is read from the result's model usage, falling back
    to the requested model.
  - **The configuration** is in `coauthor.json` under `local.models`, which overrides
    `models` in local mode, for example
    `"write": { "provider": "claude-code", "model": "sonnet" }`.
- **Not Managed Agents.** The pattern runs the agent on the owner's own persistent machine
  with any provider, so Anthropic-hosted sessions do not fit.

## 6. Job kinds

### 6.1 `write`: a new post from a brief and materials
1. **Gather.** Read the materials, and search the blyg for related items so it can link
   to them with `[[id]]`.
2. **Draft** in the owner's voice (§7).
3. **Create a draft item** through the API. The kind (thread or fragment) follows the
   length rules. The whole agent-written body is wrapped `[TK]impyrt <model>=…[/TK]`, so
   when the owner publishes it carries a whole-item `generated[]` span. Stills are
   uploaded and attached to the never-published draft, which `owner:draft` allows.
4. **Questions** for the owner go inside the draft as comments to self,
   `/* coauthor: … */`, which never reach a public page.
5. **Report** the draft link to the caller, and to the owner by Telegram.

### 6.2 `copyedit`: a pass on an existing item (draft or published)
The pass is split by #115:
- **Corrections** (spelling, punctuation, grammar, house style, broken links) are applied
  as plain edits with no disclosure, as an accepted spellcheck is.
- **Rephrasings** follow a per-job flag (D6):
  - `mode: "suggest"` (the default) leaves each one as a `/* coauthor: suggest "…" */`
    comment beside its sentence.
  - `mode: "auto"` makes the edit. Under #115 a rephrasing is generation, so each
    rewritten span is wrapped `[TK]impyrt <model>=…[/TK]` and publishes disclosed.
    "Just make the edits" still never means undisclosed rewording.

  Corrections are applied plainly in both modes.
- **Safety.**
  - Every edit is a conditional write on the item's revision.
  - If the working copy is dirty (the owner is mid-edit), the job refuses and says so.
  - It never publishes. The undo is *discard changes*.
  - The change note is drafted as `copyedit: …`.

### 6.3 `revise`: follow-up on the agent's own draft
This reads the owner's replies in `/* coauthor: … */` comments and any `revise`
instructions, and edits the same draft.

### 6.4 Video and other media
The studio hosts images only (5 MiB). PDF attachments are row 169, unbuilt, and there is
no video. So the agent:
- pulls keyframes (`ffmpeg` scene detection) and reads them as images
- transcribes any speech locally (`whisper.cpp`)
- uploads the 1–4 best stills as media on the draft
- links the video if the caller gives a public URL (the studio's embeds render a YouTube
  link as a player on public pages)

### 6.5 Not in scope for v1
- Publishing, pinning, withdrawing, settings and subscriptions.
- Writing on its own initiative. That is the Agentic digest's ground (row 168).
- Acting on mentions.
- Private items (D4).

### 6.6 Later: release posts on the official blyg
blyg.blygger.org already gets automated release posts (`blygger-org/publish_releases`,
agent-authored with Venkat supervising). When coauthor is ready, that process is ported
onto it (Venkat, session 97), **in local mode on Venkat's machine, not on the VM**
(§3.4). It needs a local grant on blyg.blygger.org, which widens D3 at that point.

## 7. Voice

- The voice (`voice/voice.md`, or the blyg's `voice`) and the blyg's
  `blygs/<name>/house.md` come from the blyg folder (§3.5). They are written with the
  owner and edited by hand, never by the agent.
- Retrieved examples are the 5–8 published items nearest the brief, read live through
  `owner:read` on that blyg only, plus any pinned in `blygs/<name>/examples/`.
- No fine-tuning and no stored embeddings in v1.

## 8. The interface other agents use

- **MCP server** at `https://coauthor.exe.xyz/mcp` (Streamable HTTP), with tools:
  - `submit_job({kind, brief, materials[], blyg, item_id?, length?, mode?})` returns `job_id`
  - `job_status(job_id)`
  - `list_jobs({state?})`
  - `add_material(job_id, …)` for large files
  - `revise_job(job_id, instructions)`
  - `cancel_job(job_id)`
- **REST** at `/jobs`: the same operations, used by the CLI.
- **Authentication, two layers.** The exe.dev policy requires the app to authenticate
  even behind the proxy.
  1. exe.dev's gate. A machine caller uses `ssh-key generate-api-key --vm=coauthor --exp=30d`.
  2. A per-caller bearer token issued by the agent (`robotics`, `venkat-cli`, …). Every
     job records who asked for it.
- **Materials** come as text inline, files multipart, or URLs the agent fetches. Each job
  has a size limit, and materials are deleted 30 days after a job closes.
- **Notifications (D5): Telegram.**
  - Sending email from the VM easily would need either a Gmail credential, which is
    account-scoped and so forbidden on a VM, or a new transactional-mail account and key.
    Neither is easy, so Telegram it is.
  - The channel is a dedicated bot (its token project-scoped, in `Code/.env.keys` and the
    VM's `.env`) messaging Venkat's chat.
  - It reports: draft ready, job failed, grant expiring.
  - An email adapter can be added later behind the same notifier interface.

## 9. The ledger, so credit can move later

Every write the agent makes is recorded on the host:

```
(job_id, caller, kind, blyg, item_id, revision_before, revision_after,
 role: 'writer' | 'editor', words_written, words_changed, model, at)
```

- When the owner publishes, the agent records `version` by polling.
- The ledger is copied into `jobs/` reports by `coauthor sync`.
- Nothing is credited on the wire before M5.

**When multi-author M5 ships:**
- Coauthor becomes an `agent:` person with `operator` set to the owner and `model`
  declared (tn-6 §5.6 item 1).
- **Writer credit.** `author_id` on items it wrote can be reassigned to it.
  - Stored bylines are frozen per version, so **past versions keep the owner's byline**.
    That is correct, since they were published under it.
  - The credit appears from the next version. The ledger lists the candidates for a
    maintenance republish.
- **Editor credit** is in no plan yet, because `author_id` is single. Two candidates:
  - (i) a changelog-note convention, `copyedit: … (coauthor)`, which needs nothing new
  - (ii) an `editors` member in the studio's `author` grammar, which reaches the wire

  Recommended: (i) now, and (ii) taken to Fable with the M5 round (identity semantics,
  #58).

## 10. Security and blast radius

- **The studio token** can read drafts, reading material and settings, and can write
  drafts and media. It cannot publish and cannot see private items. The worst case from
  prompt injection is a bad draft the owner sees first.
- **The service runs as its own user**, `coauthor`, with no sudo and no login shell,
  under a hardened systemd unit that can write only `/srv/coauthor` (exe.dev policy 6).
- **The blyg folder is read-only** to the agent, so injected text cannot rewrite the
  voice or configuration.
- **Inputs are untrusted:** materials, archive items, reading items. They are data in the
  prompt. There is no shell over caller input. `ffmpeg` and `whisper` run with fixed
  arguments.
- **No account-scoped credential on the host** (exe.dev policy). It holds only:
  - one read-only deploy key, for the private blyg folder (the agent repository is
    public and is cloned over HTTPS with no credential)
  - the per-org blyg Anthropic key
  - the Telegram bot token, once it exists (deferred, §11)
  - optional provider keys

  `ssh exe.dev whoami` must fail from the VM, checked on a timer.
- **Revoking** the grant in the studio's Client access page cuts the agent off at once.

## 11. Decisions

**Answered (Venkat, session 97):**
- **D1** The agent is public reference code under the blygger org. Owner data lives in a
  private blyg folder, `Publishing/vgr-blyg/`, which is also where other agents can put
  materials. The recommended pattern is a local blyg folder plus an agent on a persistent
  machine. Agents built on the reference always pull its latest design.
- **D2** API keys. Sonnet 5.5 by default, with room for OpenAI or any provider. Venkat's
  deployment uses the venkateshrao blyg key; other deployments need not share one.
  **Amended for local mode (session 97):** on the owner's own machine, model calls go
  through headless `claude -p` on the owner's plan (§3.4, §5).
- **D3** venkateshrao.com/blyg only.
- **D4** No private access for now.
- **D5** Email if easy, otherwise Telegram. Email is not easy from a VM (§8), so Telegram.
  **Deferred at C0 (Venkat, 2026-12-08: "not essential").** Until the bot exists, the
  notifier writes to the journal and to the job report, and `coauthor status` shows
  grant expiry.
- **D7** "coauthor" for now: repository `blygger/blygger-coauthor`, CLI and service
  `coauthor`, VM `coauthor`.

- **D6** Copyedit rephrasings follow a flag: `suggest` uses comments, `auto` makes the
  edits (as disclosed spans, by #115). The default is `suggest`.
- **D8** The latest design comes from the blygger org repository
  `blygger/blygger-coauthor`, with its own releases. It is a dependent subproject: it
  does not ship with the studio, and each release may require a minimum studio version
  (`minStudio`, checked through `/capabilities`).
- **D9** The host upgrades the agent's code itself, daily, with the checks gating the
  restart. The OS is out of scope.

## 12. Build order

| Step | What | Done when |
|---|---|---|
| C0 | `blygger-coauthor` and `vgr-blyg` repositories scaffolded; VM `coauthor`, systemd, service user, read-only deploy key, key placement, inventory entries (Telegram bot deferred) | `whoami` fails from the VM; health page behind the exe.dev login |
| C1 | OAuth client: register, PKCE grant, refresh, expiry warning | A grant on venkateshrao with `owner:read owner:draft`, visible and revocable in Client access |
| C2 | Job queue, REST, caller tokens, CLI `submit`/`status`/`sync`, notifier (journal and report; Telegram when the bot exists) | A job from `vgr-blyg/inbox/` returns an id; its report lands in `jobs/` |
| C3 | `write` with text materials, voice, `impyrt`, comments to self; the Anthropic adapter; the **daily cost circuit breaker** (exe.dev policy 7: autonomous LLM calls need one in the app, after Humboldt's `daemon/costs.py`) | A draft on venkateshrao; once Venkat publishes it, it shows his byline and one whole-item generated span |
| C4 | MCP over the same operations | A Claude Code session in `phyint/` submits a job through MCP |
| C5 | Video and images | The robotics example end to end |
| C6 | `copyedit` and `revise` | Corrections applied plainly, suggestions as comments; refused on a dirty working copy |
| C6b | Local mode: the `coauthor` command (`run`, `grant --local`, `status`), loopback grant with state in `~/.local/state/coauthor/`, the `claude-code` provider (local only), the build step for the installed command | `coauthor run write …` on this machine, with no service running, writes a draft through headless `claude -p` on Venkat's plan; the host refuses `claude-code` |
| C8 | Local web UI behind `coauthor` / `coauthor ui` (loopback, one-time token, Host and Origin checks) | **Brought forward, session 98 (§13):** the chat and ticket queue at `/app`, in both modes; `npm run local` stands in for the `coauthor` command until C6b |
| C7 | Ledger observation; `upgrade`; the OpenAI adapter | The ledger names the published version; an upgrade from one tag to the next on the VM |

A ROADMAP row is added when C0 starts: area `studio` until the repository exists, then
its own.

### To do: blyg markup for blyg-unaware drafts (Venkat, session 105, 2026-12-20)

Drafts from other agents (the phyint lab agent first) are written in plain markdown by
writers who don't know blyg syntax. **Adding the blygger markup is coauthor's job**, not
the drafting agent's. The pack-B lab post (`67rbbtt7xs93qv478xrpj90xm4`) quoted the
afternoon post as a pasted `> …` blockquote with a `— [title](url)` attribution line.
The `inbox` job kept it as written and only asked about it, so it was converted by hand
before publishing. The job should do the conversion itself:

- **A pasted quote of a blyg item** (a blockquote whose attribution links to an item page
  on this or a subscribed blyg) becomes `![[id]]` followed by `> passage`. Code copies the
  passage from the item's own text, as the digest does (§15), and never has the model
  retype it. `POST /preview` must resolve the selector. If it doesn't, the quote falls back
  to `[[id]]` and a question is asked.
- **Plain URLs to item pages** become `[[id | text]]`.
- **Hoppers** (Venkat, session 105): coauthor should **act on hopper requests** in a brief
  or the instructions ("tag for physical-intelligence"), and **add items to hoppers on its
  own initiative** when an item plainly belongs to an existing hopper. For example, every
  phyint lab notebook goes into Physical Intelligence. The afternoon post
  `1eqpg8gy8qbrk666s0enz6ry6y` was left out until it was added by hand. Today a hopper
  request only shows up as a question. **Decided (Venkat, blygger session 105,
  2026-12-21): coauthor may request `owner:manage`.** `addHopperItem` is a manage
  operation, and the grant was `owner:read owner:draft` (plus `owner:publish` for
  digests); no narrower hopper scope is needed. `owner:manage` also covers settings,
  subscriptions, signals, collections and moderation, so coauthor's own code must use it
  for hopper membership only (add, and remove what it added) until Venkat widens that.
  Adding the scope needs a re-consent on each blyg, which is Venkat's step. Initiative should be limited to existing
  hoppers (never creating one), and coauthor should report what it added.
- **Seen on the same post:** the first polish (ticket `t-e71e1969`) changed a date
  ("20 Dec 2026") and was refused by the number check. A conversion step that touches
  attribution lines must keep their numbers, or remove them deliberately as part of the
  conversion, in a way the number check knows about.

## 13. Session 98: the chat, the queue and the two templates

Venkat asked (2026-12-09) for a rudimentary chat interface that runs on localhost or behind
a password on the VM, takes simple commands, keeps work as tickets in a queue, and knows
the blyg it is working on; templates first for copyediting a whole post and writing a whole
post from a prompt and notes; the default Claude voice for now, with an empty placeholder
for his, and no option closed on how style is modelled.

**Built** (pulling pieces of C2, C3, C6 and C8 forward; no MCP, CLI, media or ledger yet):

- **`/app`**: a chat beside the ticket queue. Slash commands (`/write`, `/copyedit`,
  `/tickets`, `/cancel`, `/context`, `/use`, `/help`) are handled in code; anything else
  goes to a small router call that either makes a ticket or answers. The ticket worker runs
  one ticket at a time and reports back into the chat.
- **Authentication**: host mode adds the app's own password (`COAUTHOR_PASSWORD_HASH`,
  scrypt) behind exe.dev's gate; local mode binds `127.0.0.1:8765` with a one-time token
  traded for a cookie, a loopback-only Host check and its own loopback OAuth callback, as
  §3.4 fixed. Both: an HMAC-signed `SameSite=Lax` cookie keyed by the password, and every
  POST must come from the app's own origin. `/oauth/callback` stays ungated (state plus
  PKCE protect it).
- **Context scaffolding** (`src/context.ts`): one compact system prompt per call, in the
  layers of §3.5: reference rules and syntax (`prompts/rules.md`, `prompts/syntax.md`),
  the blyg's facts (manifest title, author, studio version, the grant's scopes and API
  operations from `/capabilities`), the voice, the house style, recent items with ids, then
  the job's instructions (`prompts/jobs/*.md`, `prompts/chat.md`). Facts are cached ten
  minutes.
- **Voice, left open**: `voice` may be a file or a list of files read in order (a
  `soul.md` beside a style guide fits without code changes); a file that is only an HTML
  comment is empty. With none, the prompt asks for a plain default voice and no imitation.
  Venkat's `voice/voice.md` is now such a placeholder.
- **`copyedit`** (§6.2): one call returns the whole text plus corrections, suggestions
  and a summary. Code then refuses the write if any protected token (quote directives,
  links, `[TK]` scopes, comments, code, display maths) was lost or altered, or if anything
  was added other than coauthor's own comments (suggest) or `impyrt` spans naming the model
  that answered (auto). A published item with unpublished changes is refused; the write is
  conditional on the revision read.
- **`write`** (§6.1, text only): one call returns kind, text, questions and a summary.
  Code wraps the whole text once as `[TK]impyrt <model>=…[/TK]` (stripping any wrapper the
  model wrote itself, found by the live test), puts questions above it as
  `/* coauthor: … */`, keeps `[[id]]` links only to ids it knows exist (recent items,
  related search hits, ids in the notes) because links inside `impyrt` resolve at publish,
  and makes a thread of an over-long fragment.
- **Models**: the `anthropic` adapter (streaming, adaptive thinking, structured JSON output,
  server-side refusal fallback "default") and the `claude-code` adapter (local only); one
  model per function (`write`, `copyedit`, `chat`), `local.models` overriding in local
  mode. The **daily cost circuit breaker** (exe.dev policy 7) wraps every provider.
- **The studio check**: each ticket checks the node's `generator` against `minStudio`
  before anything else.

**Verified:** 43 tests on a fake studio; the live tests against Sonnet 5.5 (copyedit kept
every directive, link and comment while fixing the grammar; write produced one disclosed
draft; the router turned "please proofread … and just make the edits" into an `auto`
copyedit ticket); the UI driven in Chromium at desktop and phone widths, in local mode
against the real `vgr-blyg` folder, with a free-text answer through `claude-code`.

**Later the same session (2026-12-09):** deployed to `coauthor.exe.xyz` with a password;
the first live draft (`/write 3 elephant jokes`) published by Venkat's hand; then the
**`inbox` job** (`src/inbox.ts`): `/inbox <entry> <instructions>` pulls the blyg folder,
polishes `post.md` with the brief, links related items found by the instructions' content
words, and code refuses any change to a number, a `media/` reference or a comment, moves
comments above one `[TK]impyrt=` span (no model named: the drafting agent's is unknown),
uploads images into the draft and leaves video and sound out with a note. Its first run
made the lidar lab-notebook post (`5h870ecavkk2mnv24vy1jjnppn`, six images, $0.055).
Video waits on the studio (ROADMAP row 190); publishing stays the owner's (Fable brief).

**Not yet, as first written:** no draft has been written on a live blyg (local mode needs its own grant on
venkateshrao, and the VM needs the deploy and a password); revise (§6.3), MCP (C4), the
CLI (C6b), media (C5), the ledger (C7), notifications.

## 14. Session 103: the local `coauthor` command (C6b, first cut)

Venkat asked (2026-12-19) for a local version of the publishing agent, the same as the VM
one except that it uses headless Claude and runs on demand, with no cron or launchd.

**Built:** `src/cli.ts` behind `bin/coauthor`: `run inbox|write|copyedit`, `inbox`,
`grant`, `status`, `ui`. `run` calls the same jobs as the VM's ticket worker through
`Coauthor.runJob`, and records each run as a ticket (caller `cli`), so `coauthor ui` shows
it. Exit status is 0 when a draft exists. Local mode no longer pulls the blyg folder,
because it is the owner's working copy. The local grant registers as `coauthor (local)`
on the loopback callback, and `grant` listens only until the studio redirects back (ten
minutes at most).

**Not yet:** `run write --materials` (the write job is text only); the `dist/` build for
an npm-installed command (the wrapper runs `src/*.ts` from a checkout); the UI's idle
exit; a local grant on venkateshrao, which needs Venkat's consent.

**The exe.dev gateway (same session).** A third provider, `exe-gateway`: the Anthropic
adapter pointed at `https://llm.int.exe.xyz`, which any VM on the exe.dev account reaches
with no API key (the "llm" integration is attached to all VMs, and its secret is injected
at the network edge). It bills the account's Shelley credits. Measured on Haiku, Sonnet
and Opus 5.5 with the `exedev-gateway-cost` header, the charge is **1.10× Anthropic list
price**. Streamed answers carry no such header, so the breaker charges list × 1.10. The
gateway also serves OpenAI, xAI, Google and open models through OpenAI-style APIs, which
need an adapter not yet written. So the provider choice per deployment is: `anthropic`
(a key; anywhere), `exe-gateway` (exe.dev VMs), and `claude-code` (local only). Venkat's
VM moved to the gateway on 2026-12-19, and his local runs stay on `claude-code`.

## 15. Session 103: scheduled digests

Venkat asked (2026-12-19) for a Saturday-morning post summarising the past week of his
blygs: a thread with a generated title phrase and theme list, then the new items and the
majorly updated ones, each with a summary line, a date and a quote. The lookup was to be
mechanical, with only the words model-driven. It is built as a generic feature, `digests`
in `coauthor.json`, the same in both deployments.

- **Configuration.** Each digest has a `name`, the `blyg` it drafts on, its `sources`
  (default: that blyg), a `schedule` (`every` day, week or month, a `day`, a `time`, an
  IANA `timezone`), a `title` template (`{dd} {d} {Mon} {MON} {Month} {yy} {yyyy}` and the
  required `{highlight}`), `quoteWholeUnder` (300), `themeWords` (50), `sections`,
  `showTime` and `maxItems` (no limit by default: every item gets a summary and a quote; with a limit, later items are listed as links).
- **Period.** From the previous scheduled instant (exclusive) to the latest one at or
  before now (inclusive), computed in the schedule's timezone (`src/schedule.ts`; DST
  holds the wall-clock time).
- **Lookup (code).** Public items, newest `updated` first, scanned until one is older
  than the period. NEW: version 1 was published in the period. UPDATED: version 1 came
  before the period, and a version in it has a change note whose first word is "major",
  or the studio's classifier called it `major`. The version described is the latest one
  as of the period's end, and an item withdrawn by then is left out. Coauthor's own
  digests are left out twice: by the ids it recorded, and by a heading that matches the
  title template, so a digest drafted by another deployment is caught as well.
- **Quotes (code).** An item whose text is under `quoteWholeUnder` characters is
  transcluded whole. For a longer one, code numbers the sentences of its own paragraphs
  (no quoted layers, headings or code), the model picks a run of them in one paragraph,
  and code copies those words, markdown-escaped, into `![[id]]` + `> passage`.
- **Words (model, the `digest` function, falling back to `write`).** The highlight phrase,
  the theme phrases and one summary line per item, each a `[TK]impyrt <model>=…[/TK]` span.
  No directive is ever inside a scope.
- **Check (studio).** `POST /preview` (owner:draft) judges every quote. A refused passage
  falls back to a plain `[[id]]` link, with a `/* coauthor: */` note above the thread.
- **Draft.** One thread draft on the digest's blyg. Publishing stays the owner's. A quiet
  period writes nothing and calls no model.
- **Running.** In host mode the service ticks every five minutes. A digest whose latest
  period has not been attempted, and ended less than two days ago, is claimed and
  queued as a ticket (caller `schedule`). A failed run is not retried by the clock. In
  local mode the owner's cron or launchd job runs `coauthor run digest --due`, hourly (`coauthor
  schedule [--launchd]` prints the entry); the schedule itself stays in `coauthor.json`.
  `/digest [name] [dry]` in the chat and `coauthor run digest [NAME] [--dry-run]` run the
  latest period on demand, and a dry run lists without a model call or a claim.
- **State.** `digests.json` in the state directory: each digest's last attempted period
  and its runs (period, draft id).

**Digests publish themselves (same session, Venkat).** "We want publish to be automatic,
not wait for my approval." A digest with `publish: true` publishes its thread once the
studio's `POST /preview` of the final text, after any quote fallbacks, reports no errors.
A preview that never accepts the text, or a grant without the scope, leaves the draft and
says why. Only such a blyg's grant asks for `owner:publish` (`OPTIONAL_SCOPES` in
`src/oauth.ts`). A client registered without the scope registers again when consent next
starts, so turning publishing on means reconnecting the blyg once. Every other job still
only drafts. This settles the `/publish` question in `fable-brief.md` for digests only.
Venkat's title is now "Digest {dd} {Mon} {yy}: {highlight}" (the default too).
