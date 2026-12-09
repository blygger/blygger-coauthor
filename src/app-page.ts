// The chat and ticket queue page (/app). Deliberately plain: a chat on the left, the
// queue on the right, one sign-in panel. The script is a separate file (/app.js) so the
// page can run under `script-src 'self'` with no inline code.

export const APP_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>coauthor</title><link rel="stylesheet" href="/app.css"></head>
<body>
<header class="top"><span class="mark">coauthor</span><span id="blyg" class="blyg"></span><span id="budget" class="meta"></span>
<nav><a href="/">connections</a><button id="logout" class="link" hidden>sign out</button></nav></header>
<section id="signin" class="signin" hidden>
  <h1>Sign in</h1>
  <p id="signin-text" class="meta"></p>
  <form id="login" hidden><input id="password" type="password" autocomplete="current-password" placeholder="Password" required><button>Sign in</button></form>
  <p id="signin-error" class="error"></p>
</section>
<main id="app" class="app" hidden>
  <section class="chat">
    <ol id="messages" class="messages" aria-live="polite"></ol>
    <form id="say" class="say">
      <textarea id="text" rows="3" placeholder="/write a post about …   (notes on the next lines)&#10;/copyedit <item id or URL> [auto]&#10;or just ask"></textarea>
      <button>Send</button>
    </form>
    <p class="hint">Enter sends; Shift+Enter adds a line. <code>/help</code> lists commands. coauthor writes drafts only; you publish.</p>
  </section>
  <aside class="queue">
    <h2>Tickets</h2>
    <ol id="tickets" class="tickets"></ol>
  </aside>
</main>
<script src="/app.js" type="module"></script>
</body></html>`;

export const APP_CSS = `
:root{color-scheme:light dark;--bg:#fbfaf7;--fg:#1d1d1b;--muted:#6b6a65;--line:#e4e1d8;--accent:#3b5bdb;--ok:#2b8a3e;--warn:#b35c00;--bad:#c92a2a;--card:#fff;--mine:#eef1fd}
@media (prefers-color-scheme:dark){:root{--bg:#161614;--fg:#ecebe6;--muted:#a3a19a;--line:#2f2e2a;--accent:#8ea6ff;--ok:#69db7c;--warn:#ffa94d;--bad:#ff8787;--card:#1e1e1b;--mine:#232842}}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;display:flex;flex-direction:column}
code{font:.9em ui-monospace,SFMono-Regular,Menlo,monospace}
.top{display:flex;align-items:center;gap:1rem;padding:.6rem 1rem;border-bottom:1px solid var(--line)}
.mark{font:600 .8rem/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.blyg{font-weight:600}
.meta{color:var(--muted);font-size:.85rem}
.top nav{margin-left:auto;display:flex;gap:1rem;align-items:center}
a{color:var(--accent)}
.link{background:none;border:0;color:var(--accent);cursor:pointer;font:inherit;padding:0}
.signin{max-width:26rem;margin:4rem auto;padding:0 1rem}
.signin form{display:flex;gap:.5rem}
input,textarea{font:inherit;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:.55rem .7rem;width:100%}
button{font:inherit;font-weight:600;border:0;border-radius:8px;background:var(--accent);color:#fff;padding:.55rem 1rem;cursor:pointer}
button:disabled{opacity:.5;cursor:default}
.error{color:var(--bad)}
.app{flex:1;display:grid;grid-template-columns:minmax(0,1fr) 22rem;min-height:0}
.chat{display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--line)}
.messages{flex:1;overflow-y:auto;list-style:none;margin:0;padding:1rem;display:flex;flex-direction:column;gap:.75rem}
.msg{max-width:46rem;padding:.6rem .8rem;border-radius:10px;background:var(--card);border:1px solid var(--line);white-space:pre-wrap;word-wrap:break-word}
.msg.owner{align-self:flex-end;background:var(--mine)}
.msg .when{display:block;color:var(--muted);font-size:.75rem;margin-bottom:.2rem}
.say{display:flex;gap:.5rem;padding:.75rem 1rem 0;align-items:flex-end}
.say textarea{resize:vertical;min-height:3.2rem}
.hint{color:var(--muted);font-size:.8rem;margin:.4rem 1rem .8rem}
.queue{overflow-y:auto;padding:1rem}
.queue h2{font-size:1rem;margin:0 0 .75rem}
.tickets{list-style:none;padding:0;margin:0;display:grid;gap:.6rem}
.ticket{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:.6rem .75rem;font-size:.9rem}
.ticket .head{display:flex;gap:.5rem;align-items:baseline}
.ticket .id{font:.8rem ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--muted)}
.status{font-weight:600;font-size:.8rem;margin-left:auto}
.status.done{color:var(--ok)}.status.failed{color:var(--bad)}.status.running{color:var(--accent)}.status.queued,.status.cancelled{color:var(--muted)}
.ticket details{margin-top:.35rem}
.ticket summary{cursor:pointer;color:var(--muted);font-size:.8rem}
.ticket ul{margin:.3rem 0 0;padding-left:1.1rem;color:var(--muted);font-size:.8rem}
.ticket .err{color:var(--bad);font-size:.85rem;margin:.3rem 0 0}
@media (max-width:520px){#budget{display:none}}
@media (max-width:760px){.app{grid-template-columns:1fr;grid-template-rows:minmax(0,1fr) auto}.chat{border-right:0}.queue{border-top:1px solid var(--line);max-height:35vh}}
`;

export const APP_JS = `
const $ = s => document.querySelector(s);
const api = async (path, body) => {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (res.status === 401) { signedOut(); throw new Error('signed out'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
};
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const time = iso => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
// Links in coauthor's replies: URLs become anchors, everything else stays text.
const linkify = s => esc(s).replace(/https?:\\/\\/[^\\s<]+/g, u => '<a href="' + u + '" target="_blank" rel="noopener">' + u + '</a>');

let state = null, seen = 0;

function signedOut() {
  $('#app').hidden = true; $('#logout').hidden = true; $('#signin').hidden = false;
  if (state && state.mode === 'host') { $('#signin-text').textContent = 'This coauthor is password protected.'; $('#login').hidden = false; }
  else $('#signin-text').textContent = 'Open the link coauthor printed when it started; it signs you in once.';
}

async function start() {
  state = await fetch('/api/state').then(r => r.json());
  const token = new URLSearchParams(location.hash.slice(1)).get('t');
  if (token) { history.replaceState(null, '', location.pathname); await fetch('/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) }); state = await fetch('/api/state').then(r => r.json()); }
  if (!state.signedIn) return signedOut();
  $('#signin').hidden = true; $('#app').hidden = false; $('#logout').hidden = state.mode !== 'host';
  render();
  await refresh();
  setInterval(refresh, 3000);
}

function render() {
  $('#blyg').textContent = state.current ? state.blygs.find(b => b.name === state.current)?.title || state.current : '';
  $('#budget').textContent = state.budget ? '$' + state.budget.spentToday.toFixed(2) + ' of $' + state.budget.dailyUsd.toFixed(2) + ' today' : '';
}

async function refresh() {
  const [chat, tickets, st] = await Promise.all([api('/api/chat'), api('/api/tickets'), fetch('/api/state').then(r => r.json())]);
  state = st; render();
  if (chat.messages.length !== seen) {
    const list = $('#messages');
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    list.innerHTML = chat.messages.map(m => '<li class="msg ' + m.role + '"><span class="when">' + (m.role === 'owner' ? 'you' : 'coauthor') + ' · ' + time(m.at) + '</span>' + (m.role === 'owner' ? esc(m.text) : linkify(m.text)) + '</li>').join('');
    if (atBottom || seen === 0) list.scrollTop = list.scrollHeight;
    seen = chat.messages.length;
  }
  $('#tickets').innerHTML = tickets.tickets.slice().reverse().map(t => {
    const r = t.result;
    const out = r ? '<div><a href="' + esc(r.url) + '" target="_blank" rel="noopener">' + (t.input.kind === 'write' ? 'open the draft' : r.changed ? 'open the edited item' : 'item (unchanged)') + '</a> · ' + esc(r.model) + (t.cost ? ' · $' + t.cost.toFixed(3) : '') + '</div>' : '';
    const err = t.error ? '<p class="err">' + esc(t.error) + '</p>' : '';
    const log = t.log.length ? '<details><summary>log (' + t.log.length + ')</summary><ul>' + t.log.map(l => '<li>' + esc(l.text) + '</li>').join('') + '</ul></details>' : '';
    const cancel = t.status === 'queued' ? ' <button class="link" data-cancel="' + t.id + '">cancel</button>' : '';
    return '<li class="ticket"><div class="head"><span class="id">' + t.id + '</span><span>' + esc(t.blyg) + '</span><span class="status ' + t.status + '">' + t.status + '</span></div><div>' + esc(t.title) + cancel + '</div>' + out + err + log + '</li>';
  }).join('') || '<li class="meta">No tickets yet.</li>';
}

$('#say').addEventListener('submit', async e => {
  e.preventDefault();
  const text = $('#text').value.trim();
  if (!text) return;
  const button = $('#say button'); button.disabled = true;
  try { await api('/api/chat', { text }); $('#text').value = ''; await refresh(); }
  catch (err) { alert(err.message); }
  finally { button.disabled = false; $('#text').focus(); }
});
$('#text').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#say').requestSubmit(); } });
$('#tickets').addEventListener('click', async e => { const id = e.target.dataset && e.target.dataset.cancel; if (id) { await api('/api/tickets/' + id + '/cancel', {}); refresh(); } });
$('#login').addEventListener('submit', async e => {
  e.preventDefault();
  const res = await fetch('/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: $('#password').value }) });
  if (res.ok) { $('#signin-error').textContent = ''; start(); } else $('#signin-error').textContent = 'That did not work.';
});
$('#logout').addEventListener('click', async () => { await fetch('/logout', { method: 'POST' }); location.reload(); });
start();
`;
