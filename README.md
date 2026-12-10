# blygger-coauthor

A writer/editor agent for a [blyg](https://blygger.org). It drafts posts and copyedits
existing ones through the studio's own OAuth, and other agents can hand it work: notes and
a video from a lab notebook, a brief from its owner, a copyedit pass on a published item.

**Status: C1, plus a first chat interface.** The OAuth grant per blyg works, and a chat
page (`/app`) turns requests into tickets in a queue, with two template jobs: `write` a
whole post from a prompt and notes, and `copyedit` a whole post. The design and the build
order are in [`docs/design.md`](docs/design.md).

## The pattern

Two halves, kept apart:

- **This repository** is the agent: the harness, job kinds, prompt templates, the studio
  client, model adapters, the MCP and REST interface, and the CLI. It holds no owner
  data, and anyone can run it.
- **A blyg folder** is the owner's own private repository: voice, house style, which blygs
  and models to use, an inbox for materials, and job reports. It lives on the owner's
  machines and may be offline. A git remote is where the agent picks it up.

The agent runs on a persistent machine, such as a cloud VM or a desktop. It reads the blyg
folder with a read-only key and never writes to it.

## What it may do

The agent's grant on the blyg is `owner:read` and `owner:draft`. It writes drafts and
working copies; **the owner publishes**. Under the Blygger rulings this means:

- the owner's byline
- a disclosed `generated[]` span naming the model (tn-6 §5.6, #38, #66)
- proofreading corrections that publish undisclosed, because they are not generation
  (#115)

It never pins, withdraws or changes settings.

## Studio compatibility

Each release declares the oldest studio it supports, as `blygger.minStudio` in
`package.json`. Before every job the agent reads the node's `/capabilities`, and refuses
a node older than that.

## The chat and the queue

Open `/app`. Talk to coauthor in plain words, or use commands:

- `/write <what the post is about>`, with notes on the following lines (`--thread` or
  `--fragment` to choose the kind). The result is one draft whose whole text is a disclosed
  generated span; coauthor's questions go at the top as comments to self.
- `/copyedit <item id or URL> [auto]`. Corrections are applied plainly. Rephrasings are
  left as `/* coauthor: suggest … */` comments, or with `auto` made and disclosed as
  generated spans. It refuses a published item with unpublished changes, and a change that
  would alter a quote, link, scope, comment or code.
- `/inbox` lists the draft posts waiting in the blyg folder's `inbox/` (each a folder with
  a `post.md`, an optional `brief.md` and `media/`); `/inbox <entry> <instructions>`
  polishes one into a studio draft. The model may not change a number, an image or a
  comment (code checks); images up to 5 MB are uploaded into the draft; video and sound
  are left out with a note, since the studio takes images only. The whole text is
  disclosed as generated, with no model named, because the drafting agent's is unknown.
- `/tickets`, `/cancel <id>`, `/context`, `/use <blyg>`, `/help`.

Every job reads the blyg first, and every model call carries one compact system prompt built
in layers: the reference rules and syntax (`prompts/`), the blyg's title, studio version
and what the grant can call (from its manifest and `/capabilities`), the voice files,
the house style, recent items (so links use real ids), then the job's own instructions.
With no voice written, coauthor uses a plain default voice. `voice` in `coauthor.json`
may name one file or a list, and a file that is only an HTML comment counts as empty.

A daily cost circuit breaker (`budget.dailyUsd`, default $5) refuses model calls once the
day's spend reaches it.

## Running it on your own machine (local mode)

```bash
npm install
BLYG_FOLDER=~/path/to/your-blyg-folder npm run local
```

It listens on `127.0.0.1:8765` only and prints a one-time sign-in link. State, including
the grant, lives in `~/.local/state/coauthor/`, never in the blyg folder. Connect the blyg
from the connections page (`/`): local mode registers its own client, with a loopback
callback. Model calls use `local.models` from `coauthor.json` when present, for example
the `claude-code` provider, which runs headless `claude -p` on your own Claude login.

## Running a host

```bash
# on the host, as a sudo-capable user
git clone https://github.com/blygger/blygger-coauthor.git && cd blygger-coauthor
BLYG_REPO=git@github.com:<you>/<your-blyg-folder>.git bash deploy/provision.sh
```

What `deploy/provision.sh` does:
- creates the service user
- installs a pinned, checksum-verified Node
- generates the blyg folder's deploy key and prints it, for you to add as **read-only**
- installs the systemd service and a daily isolation check

The isolation check asserts that the host holds no account-scoped credential.

Then set a password for the chat: `npm run hash-password` (it reads the password from
stdin) prints `COAUTHOR_PASSWORD_HASH=…`; put that line, and the model key named in
`coauthor.json`, in `/srv/coauthor/.env`. Without a password the chat and its API refuse
every session.

Requires Node 24 or later. One runtime dependency, the Anthropic SDK.

## Tests

`npm test` runs everything against a fake studio and a scripted model. `npm run
typecheck` checks the types. `npm run test:live` makes real Sonnet calls (a few cents) and
needs `ANTHROPIC_API_KEY`.

## License

Code: MIT. `docs/`: CC-BY-4.0.
