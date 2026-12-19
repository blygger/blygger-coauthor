// A fake studio for the OAuth client's tests, as a fetch function. It mimics the
// behaviours of blygger-studio's provider that the client depends on: dynamic
// registration, S256 PKCE, client_secret_basic, offline_access-gated refresh tokens that
// rotate, a JWT access token carrying grantExpires, and an owner who may untick scopes.
import { createHash, randomUUID } from 'node:crypto';

export const ORIGIN = 'https://blyg.example.test/blyg/';
export const API = 'https://blyg.example.test/blyg/api';
const ISSUER = 'https://blyg.example.test/blyg/studio/auth';

export type FakeVersion = { version: number; kind?: 'fragment' | 'thread' | 'withdrawn'; contentMd?: string; contentHtml: string; publishedAt: string; note?: string | null; changeClass?: { category: 'refresh' | 'typo' | 'minor' | 'major' | null } | null };
export type FakeItem = { id: string; revision: number; kind: 'fragment' | 'thread'; status: 'draft' | 'public' | 'private' | 'withdrawn'; version: number; contentMd: string; dirty: boolean; updated: string; versions?: FakeVersion[] };

/** The text a quote is checked against: tags stripped, entities decoded, whitespace
 *  collapsed. An independent restatement of the studio's selection text, for tests. */
export function fakeSelectionText(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}

type Code = { clientId: string; challenge: string; redirectUri: string; scope: string[]; resource: string };

export function fakeStudio(opts: { version?: string; generator?: string; title?: string; now: () => number; grantSeconds?: number }) {
  const clients = new Map<string, { secret: string; redirectUris: string[] }>();
  const codes = new Map<string, Code>();
  const refresh = new Map<string, { clientId: string; scope: string[] }>();
  const access = new Map<string, string[]>();
  const counts = { register: 0, refresh: 0, token: 0, listPages: 0, versionReads: 0 };
  const previews: string[] = [];
  const publishes: string[] = [];
  /** Item ids whose quotes preview refuses, whatever the passage. */
  const refuse = new Set<string>();
  const registrations: Array<Record<string, unknown>> = [];
  let grantExpires = 0;
  const items = new Map<string, FakeItem>();
  const writes: Array<{ method: string; id: string; contentMd: string }> = [];
  const uploads: Array<{ id: string; itemId: string; name: string; mime: string; bytes: number; alt?: string }> = [];
  let seq = 0;
  const newItemId = () => `${(++seq).toString(36).padStart(4, '0')}${'x'.repeat(22)}`;

  const jwt = (claims: Record<string, unknown>) =>
    [Buffer.from('{"alg":"none"}').toString('base64url'), Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');

  const issue = (clientId: string, scope: string[]) => {
    const token = jwt({ azp: clientId, scope: scope.join(' '), grantExpires, jti: randomUUID() });
    access.set(token, scope);
    const body: Record<string, unknown> = { access_token: token, token_type: 'Bearer', expires_in: 3600, scope: scope.join(' ') };
    if (scope.includes('offline_access')) {
      const r = randomUUID();
      refresh.set(r, { clientId, scope });
      body.refresh_token = r;
    }
    return Response.json(body);
  };

  const authClient = (req: Request) => {
    const header = req.headers.get('authorization') ?? '';
    const [id, secret] = Buffer.from(header.replace(/^Basic /, ''), 'base64').toString().split(':').map(decodeURIComponent);
    const client = clients.get(id);
    return client && client.secret === secret ? id : null;
  };

  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const path = url.href.split('?')[0];
    if (path === ORIGIN + 'blyg.json') return Response.json({ blyg: '0.4', title: opts.title ?? 'Test Blyg', generator: opts.generator ?? `blygger-studio/${opts.version ?? '0.78.0'}` });
    if (path === ISSUER + '/.well-known/openid-configuration') {
      return Response.json({ issuer: ISSUER, authorization_endpoint: ISSUER + '/oauth2/authorize', token_endpoint: ISSUER + '/oauth2/token', registration_endpoint: ISSUER + '/oauth2/register' });
    }
    if (path === ISSUER + '/oauth2/register' && req.method === 'POST') {
      counts.register++;
      const body = (await req.json()) as { redirect_uris: string[]; token_endpoint_auth_method: string };
      registrations.push(body);
      const id = randomUUID(), secret = randomUUID();
      clients.set(id, { secret, redirectUris: body.redirect_uris });
      return Response.json({ client_id: id, client_secret: secret, redirect_uris: body.redirect_uris }, { status: 201 });
    }
    if (path === ISSUER + '/oauth2/token' && req.method === 'POST') {
      counts.token++;
      if (req.headers.get('content-type') !== 'application/x-www-form-urlencoded') return Response.json({ error: 'invalid_request' }, { status: 400 });
      const clientId = authClient(req);
      if (!clientId) return Response.json({ error: 'invalid_client' }, { status: 401 });
      const form = new URLSearchParams(await req.text());
      if (form.has('resource')) return Response.json({ error: 'invalid_request', error_description: 'never add audiences at token exchange' }, { status: 400 });
      if (form.get('grant_type') === 'authorization_code') {
        const code = codes.get(form.get('code') ?? '');
        codes.delete(form.get('code') ?? '');
        const verifier = form.get('code_verifier') ?? '';
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        if (!code || code.clientId !== clientId || code.challenge !== challenge || code.redirectUri !== form.get('redirect_uri')) {
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        }
        return issue(clientId, code.scope);
      }
      if (form.get('grant_type') === 'refresh_token') {
        counts.refresh++;
        const r = refresh.get(form.get('refresh_token') ?? '');
        refresh.delete(form.get('refresh_token') ?? '');
        if (!r || r.clientId !== clientId || grantExpires * 1000 <= opts.now()) return Response.json({ error: 'invalid_grant', error_description: 'Authorization has expired or been revoked' }, { status: 400 });
        return issue(clientId, r.scope);
      }
      return Response.json({ error: 'unsupported_grant_type' }, { status: 400 });
    }
    if (path.startsWith(API + '/')) {
      const scope = access.get((req.headers.get('authorization') ?? '').replace(/^Bearer /, ''));
      if (!scope) return Response.json({ error: 'unauthorized' }, { status: 401 });
      const rest = path.slice(API.length);
      if (rest === '/capabilities') {
        return Response.json({ contractVersion: '7.5.0', scopes: scope.filter(s => s.startsWith('owner:') || s.startsWith('reading:')), operations: { getItem: {}, listItems: {}, search: {}, createItem: {}, updateItem: {} } });
      }
      if (rest === '/items' && req.method === 'GET') {
        const status = url.searchParams.get('status');
        const limit = Number(url.searchParams.get('limit') ?? 100);
        const offset = Number(url.searchParams.get('cursor') ?? 0);
        const all = [...items.values()].filter(i => !status || i.status === status).sort((a, b) => b.updated.localeCompare(a.updated) || b.id.localeCompare(a.id));
        counts.listPages++;
        return Response.json({ items: all.slice(offset, offset + limit).map(({ versions: _, ...i }) => i), page: { limit, nextCursor: offset + limit < all.length ? String(offset + limit) : null } });
      }
      const vm = /^\/items\/([0-9a-z]{26})\/versions$/.exec(rest);
      if (vm && req.method === 'GET') {
        const item = items.get(vm[1]);
        if (!item) return Response.json({ error: 'not found' }, { status: 404 });
        counts.versionReads++;
        const vs = (item.versions ?? []).map(v => ({ kind: v.kind ?? item.kind, itemId: item.id, version: v.version, contentMd: v.contentMd ?? item.contentMd, contentHtml: v.contentHtml, contentHash: 'h', publishedAt: v.publishedAt, note: v.note ?? null, transclusions: [], pinned: false, pinnedAt: null, stubOf: null, stubCite: null, noteGenerated: false, generated: [], changeClass: v.changeClass ?? null }));
        return Response.json({ items: vs.sort((a, b) => b.version - a.version), page: { limit: 100, nextCursor: null } });
      }
      const pm = /^\/items\/([0-9a-z]{26})\/publish$/.exec(rest);
      if (pm && req.method === 'POST') {
        if (!scope.includes('owner:publish')) return Response.json({ error: 'forbidden', code: 'insufficient-scope' }, { status: 403 });
        const item = items.get(pm[1]);
        if (!item) return Response.json({ error: 'not found' }, { status: 404 });
        const body = (await req.json()) as { expectedRevision?: number };
        if (body.expectedRevision !== item.revision) return Response.json({ error: 'revision conflict', code: 'revision-conflict' }, { status: 409 });
        item.version += 1;
        item.revision += 1;
        item.status = 'public';
        item.dirty = false;
        item.versions = [...(item.versions ?? []), { version: item.version, contentMd: item.contentMd, contentHtml: `<p>${item.contentMd}</p>`, publishedAt: new Date(opts.now()).toISOString() }];
        publishes.push(item.id);
        return Response.json({ ok: true, revision: item.revision, version: item.version });
      }
      if (rest === '/preview' && req.method === 'POST') {
        if (!scope.includes('owner:draft')) return Response.json({ error: 'forbidden' }, { status: 403 });
        const body = (await req.json()) as { contentMd: string };
        previews.push(body.contentMd);
        const errors: Array<{ id: string; directive: string; reason: string }> = [];
        const lines = body.contentMd.split('\n');
        lines.forEach((line, i) => {
          const d = /^!\[\[([0-9a-z]{26})\]\]$/.exec(line.trim());
          if (!d) return;
          const target = items.get(d[1]);
          if (!target || target.status !== 'public') return void errors.push({ id: d[1], directive: line, reason: 'unknown item' });
          const next = lines[i + 1] ?? '';
          if (!next.startsWith('> ')) return;
          const passage = next.slice(2).replace(/\\([!-/:-@[-`{-~])/g, '$1').replace(/\s+/g, ' ').trim();
          const latest = [...(target.versions ?? [])].sort((a, b) => b.version - a.version)[0];
          if (!latest || !fakeSelectionText(latest.contentHtml).includes(passage) || refuse.has(d[1])) errors.push({ id: d[1], directive: line, reason: 'the passage is not in the item' });
        });
        return Response.json({ html: '', scopes: [], errors });
      }
      if (rest === '/items' && req.method === 'POST') {
        if (!scope.includes('owner:draft')) return Response.json({ error: 'forbidden' }, { status: 403 });
        const body = (await req.json()) as { mode?: string; kind: 'fragment' | 'thread'; contentMd: string };
        const id = newItemId();
        const item: FakeItem = { id, revision: 1, kind: body.kind, status: 'draft', version: 0, contentMd: body.contentMd, dirty: true, updated: new Date(opts.now()).toISOString() };
        items.set(id, item);
        writes.push({ method: 'POST', id, contentMd: body.contentMd });
        return Response.json(item, { status: 201 });
      }
      const m = /^\/items\/([0-9a-z]{26})$/.exec(rest);
      if (m && req.method === 'GET') {
        const item = items.get(m[1]);
        return item ? Response.json(item) : Response.json({ error: 'not found' }, { status: 404 });
      }
      if (m && req.method === 'PATCH') {
        const item = items.get(m[1]);
        if (!item) return Response.json({ error: 'not found' }, { status: 404 });
        const body = (await req.json()) as { contentMd: string; expectedRevision: number };
        if (body.expectedRevision !== item.revision) return Response.json({ error: 'revision conflict', code: 'revision-conflict' }, { status: 409 });
        item.contentMd = body.contentMd;
        item.revision += 1;
        item.dirty = true;
        writes.push({ method: 'PATCH', id: item.id, contentMd: body.contentMd });
        return Response.json(item);
      }
      if (rest === '/media' && req.method === 'POST') {
        const form = await req.formData();
        const file = form.get('file');
        const item = items.get(String(form.get('itemId')));
        if (!(file instanceof Blob) || !item) return Response.json({ error: 'bad upload' }, { status: 400 });
        if (!['image/png', 'image/jpeg'].includes(file.type)) return Response.json({ error: 'unsupported type' }, { status: 415 });
        if (Number(form.get('expectedRevision')) !== item.revision) return Response.json({ error: 'revision conflict' }, { status: 409 });
        if (item.status !== 'draft' && !scope.includes('owner:publish')) return Response.json({ error: 'owner:publish required' }, { status: 403 });
        item.revision += 1;
        const id = `m${uploads.length}`;
        uploads.push({ id, itemId: item.id, name: (file as File).name, mime: file.type, bytes: (await file.arrayBuffer()).byteLength, alt: form.get('alt')?.toString() });
        return Response.json({ id, url: `${ORIGIN}media/${id}/x.${file.type === 'image/png' ? 'png' : 'jpg'}`, mime: file.type, revision: item.revision }, { status: 201 });
      }
      if (rest === '/search') {
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        const hits = [...items.values()].filter(i => i.status === 'public' && q.split(/\s+/).some(w => w.length > 2 && i.contentMd.toLowerCase().includes(w)));
        return Response.json({ items: hits.map(i => ({ id: i.id, label: i.contentMd.slice(0, 40), excerpt: i.contentMd.slice(0, 80), kind: i.kind, source: 'mine', updated: i.updated, version: i.version, badge: '', subscriptionId: null, sourceTitle: null })), page: { limit: 8, nextCursor: null } });
      }
      return Response.json({ error: 'not found' }, { status: 404 });
    }
    return Response.json({ error: 'not found' }, { status: 404 });
  }) as typeof fetch;

  /** The owner opens the authorization URL and consents, optionally unticking scopes.
   *  Returns the callback query the studio would redirect to. */
  function consent(authorizationUrl: string, opt: { untick?: string[]; sessionAgeDays?: number } = {}) {
    const u = new URL(authorizationUrl);
    const p = u.searchParams;
    if (p.get('code_challenge_method') !== 'S256') throw new Error('PKCE S256 required');
    if (p.get('resource') !== API) throw new Error('REST grants must name the API resource');
    const client = clients.get(p.get('client_id') ?? '');
    if (!client || !client.redirectUris.includes(p.get('redirect_uri') ?? '')) throw new Error('unregistered redirect');
    const scope = (p.get('scope') ?? '').split(' ').filter(s => !(opt.untick ?? []).includes(s));
    // The grant ends 30 days after the approving session signed in.
    grantExpires = Math.floor(opts.now() / 1000) + (opts.grantSeconds ?? 30 * 86400) - (opt.sessionAgeDays ?? 0) * 86400;
    const code = randomUUID();
    codes.set(code, { clientId: p.get('client_id')!, challenge: p.get('code_challenge')!, redirectUri: p.get('redirect_uri')!, scope, resource: p.get('resource')! });
    return new URLSearchParams({ code, state: p.get('state')! });
  }

  /** Puts an item in the studio directly (as if the owner wrote it). */
  function seed(item: Partial<FakeItem> & { contentMd: string }): FakeItem {
    const full: FakeItem = { id: newItemId(), revision: 3, kind: 'thread', status: 'public', version: 1, dirty: false, updated: new Date(opts.now()).toISOString(), ...item };
    items.set(full.id, full);
    return full;
  }

  return { fetch: fetchFn, consent, counts, registrations, items, writes, uploads, seed, previews, refuse, publishes };
}
