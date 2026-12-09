# blygger-coauthor

A writer/editor agent for a [blyg](https://blygger.org). It drafts posts and copyedits
existing ones through the studio's own OAuth, and other agents can hand it work: notes and
a video from a lab notebook, a brief from its owner, a copyedit pass on a published item.

**Status: C0.** The host, the service and the isolation check exist. There are no jobs
yet. The design and the build order are in [`docs/design.md`](docs/design.md).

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

Requires Node 24 or later. No dependencies yet.

## License

Code: MIT. `docs/`: CC-BY-4.0.
