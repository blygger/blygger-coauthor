// The agent's own HTML pages: the connections page and the consent outcomes.
// Every page names the blyg it is about — by its title and address — because one
// coauthor may write for several blygs (docs/design.md §3.5), and an owner of several
// must always see which one a page is about. Machines use /health and /oauth/status.
import type { GrantStatus } from './oauth.ts';
import type { StudioCheck } from './studio.ts';

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const STYLE = `
:root{color-scheme:light dark;--bg:#fbfaf7;--fg:#1d1d1b;--muted:#6b6a65;--line:#e4e1d8;--accent:#3b5bdb;--ok:#2b8a3e;--warn:#b35c00;--bad:#c92a2a;--card:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#161614;--fg:#ecebe6;--muted:#a3a19a;--line:#2f2e2a;--accent:#8ea6ff;--ok:#69db7c;--warn:#ffa94d;--bad:#ff8787;--card:#1e1e1b}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:42rem;margin:0 auto;padding:3rem 1.25rem 4rem}
header{margin-bottom:2rem}
.mark{font:600 .8rem/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
h1{font-size:1.7rem;line-height:1.2;margin:.4rem 0 .5rem}
p{margin:.5rem 0}
.lede{color:var(--muted)}
.blygs{list-style:none;padding:0;margin:0;display:grid;gap:1rem}
.blyg{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:1.1rem 1.25rem}
.blyg h2{font-size:1.15rem;margin:0}
.addr{font:.9rem ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--muted);word-break:break-all}
.row{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem 1rem;margin-top:.8rem}
.state{font-weight:600}
.state.ok{color:var(--ok)}.state.warn{color:var(--warn)}.state.bad{color:var(--bad)}
.meta{color:var(--muted);font-size:.9rem}
.btn{display:inline-block;margin-left:auto;padding:.5rem .95rem;border-radius:8px;background:var(--accent);color:#fff;text-decoration:none;font-weight:600}
.btn.quiet{background:transparent;color:var(--accent);border:1px solid var(--line)}
.note{margin-top:2rem;padding-top:1rem;border-top:1px solid var(--line);color:var(--muted);font-size:.9rem}
code{font:.9em ui-monospace,SFMono-Regular,Menlo,monospace}
`;

function layout(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

export type BlygView = { name: string; origin: string; status: GrantStatus; studio: StudioCheck };

const address = (origin: string) => origin.replace(/^https:\/\//, '');
const displayName = (b: { name: string; origin: string; studio: StudioCheck }) => b.studio.title ?? address(b.origin);

function stateOf(b: BlygView): { cls: string; text: string; detail: string; action: string } {
  const s = b.status;
  if (!b.studio.ok) return { cls: 'bad', text: 'Not supported', detail: b.studio.reason, action: '' };
  if (s.status === 'granted') {
    const ends = s.grantExpires ? new Date(s.grantExpires).toUTCString().replace(/ \d\d:\d\d:\d\d GMT$/, '') : 'an unknown date';
    const soon = s.daysLeft !== null && s.daysLeft < 5;
    return { cls: soon ? 'warn' : 'ok', text: soon ? 'Connected, ending soon' : 'Connected', detail: `Can read and draft. Ends ${ends}${s.daysLeft !== null ? ` (${s.daysLeft} days)` : ''}.`, action: soon ? 'Renew' : 'Reconnect' };
  }
  if (s.status === 'expired') return { cls: 'bad', text: 'Expired', detail: 'The grant ended or was revoked. Jobs for this blyg wait until it is renewed.', action: 'Renew' };
  return { cls: 'warn', text: 'Not connected', detail: 'coauthor cannot read or draft here yet.', action: 'Connect' };
}

export function connectionsPage(blygs: BlygView[], version: string): string {
  const cards = blygs.map(b => {
    const st = stateOf(b);
    const button = st.action
      ? `<a class="btn${st.action === 'Reconnect' ? ' quiet' : ''}" href="/oauth/start?blyg=${encodeURIComponent(b.name)}">${st.action}</a>`
      : '';
    return `<li class="blyg"><h2>${escapeHtml(displayName(b))}</h2><div class="addr">${escapeHtml(address(b.origin))}</div>` +
      `<div class="row"><span class="state ${st.cls}">${st.text}</span><span class="meta">${escapeHtml(st.detail)}</span>${button}</div>` +
      `${b.studio.version ? `<div class="meta">Studio ${escapeHtml(b.studio.version)}</div>` : ''}</li>`;
  }).join('');
  return layout('coauthor — connections', `<header><div class="mark">coauthor ${escapeHtml(version)}</div><h1>Blygs coauthor writes for</h1>` +
    `<p class="lede">coauthor drafts and copyedits. It never publishes: each blyg's owner does. Connecting asks the blyg's own studio for read and draft access.</p></header>` +
    `<ul class="blygs">${cards}</ul>` +
    `<p class="note">For the full 30 days, connect from a fresh studio sign-in: a grant ends 30 days after the sign-in that approved it. Revoke at any time in the blyg's studio under More → Client access.</p>`);
}

export function connectedPage(b: { name: string; origin: string; studio: StudioCheck }, status: GrantStatus): string {
  const ends = status.grantExpires ? new Date(status.grantExpires).toUTCString().replace(/ \d\d:\d\d:\d\d GMT$/, '') : 'an unknown date';
  return layout(`coauthor — connected to ${displayName(b)}`, `<header><div class="mark">coauthor</div><h1>Connected to ${escapeHtml(displayName(b))}</h1><div class="addr">${escapeHtml(address(b.origin))}</div></header>` +
    `<p>coauthor can now read and draft on this blyg (<code>${escapeHtml(status.scope.filter(s => s.startsWith('owner:')).join(' '))}</code>). It cannot publish.</p>` +
    `<p>The grant ends <strong>${escapeHtml(ends)}</strong>${status.daysLeft !== null ? ` (${status.daysLeft} days)` : ''}.</p>` +
    `<div class="row"><a class="btn quiet" href="/">All connections</a></div>` +
    `<p class="note">Revoke at any time in the blyg's studio under More → Client access.</p>`);
}

export function problemPage(title: string, text: string, blyg?: { name: string; origin: string; studio: StudioCheck }): string {
  return layout(`coauthor — ${title}`, `<header><div class="mark">coauthor</div><h1>${escapeHtml(title)}</h1>${blyg ? `<div class="addr">${escapeHtml(displayName(blyg))} · ${escapeHtml(address(blyg.origin))}</div>` : ''}</header>` +
    `<p>${escapeHtml(text)}</p><div class="row"><a class="btn quiet" href="/">All connections</a></div>`);
}
