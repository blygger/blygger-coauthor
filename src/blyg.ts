// The studio's owner API, as far as coauthor uses it (blygger-studio docs/api.md).
// Every call is made with the blyg's own grant (owner:read owner:draft). One publish
// call exists, for a digest configured to publish itself (its blyg's grant then also
// holds owner:publish; Venkat, 2026-12-19). No pin, withdraw or delete, by design.
import type { BlygConfig } from './config.ts';

export type Item = {
  id: string;
  revision: number;
  kind: 'fragment' | 'thread';
  status: 'draft' | 'public' | 'private' | 'withdrawn';
  version: number;
  contentMd: string;
  dirty: boolean;
  updated: string;
};
/** A published version, as `GET /items/{id}/versions` lists it (newest first). */
export type Version = {
  kind: 'fragment' | 'thread' | 'withdrawn';
  itemId: string;
  version: number;
  contentMd: string;
  contentHtml: string;
  publishedAt: string;
  note: string | null;
  /** Studio-private: the change classifier's category, when it ran. */
  changeClass?: { category: 'refresh' | 'typo' | 'minor' | 'major' | null } | null;
};
export type Page<T> = { items: T[]; page: { limit: number; nextCursor: string | null } };
export type PreviewIssue = { id?: string; directive?: string; reason?: string };
export type SearchHit = { id: string; label: string; excerpt: string; kind: 'fragment' | 'thread'; source: 'mine' | 'imported'; updated: string };
export type Capabilities = { contractVersion?: string; operations?: Record<string, unknown> | string[]; scopes?: string[] };
export type Manifest = { title?: string; description?: string; author?: { name?: string; url?: string }; generator?: string };

export class BlygApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const ITEM_ID = /^[0-9a-z]{26}$/;

/** An item id from a bare id or any studio or public URL that ends in one. */
export function itemIdFrom(input: string): string | undefined {
  const s = input.trim();
  if (ITEM_ID.test(s)) return s;
  const m = /(?:^|[/=#])([0-9a-z]{26})(?:[/?#]|$)/.exec(s);
  return m?.[1];
}

export class BlygClient {
  readonly blyg: BlygConfig;
  private token: () => Promise<string>;
  private fetchFn: typeof fetch;
  constructor(blyg: BlygConfig, token: () => Promise<string>, fetchFn: typeof fetch = fetch) {
    this.blyg = blyg;
    this.token = token;
    this.fetchFn = fetchFn;
  }

  private url(path: string): URL {
    return new URL(path.replace(/^\//, ''), this.blyg.api.replace(/\/?$/, '/'));
  }

  private async call<T>(method: string, path: string, body?: unknown, query?: Record<string, string | number | undefined>): Promise<T> {
    const url = this.url(path);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    const res = await this.fetchFn(url, {
      method,
      headers: { authorization: `Bearer ${await this.token()}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new BlygApiError(`${method} ${path} answered ${res.status}: ${String(data.error ?? 'no detail')}`, res.status, typeof data.code === 'string' ? data.code : undefined);
    return data as T;
  }

  async manifest(): Promise<Manifest> {
    const res = await this.fetchFn(new URL('blyg.json', this.blyg.origin), { headers: { accept: 'application/json' } });
    if (!res.ok) throw new BlygApiError(`manifest answered ${res.status}`, res.status);
    return (await res.json()) as Manifest;
  }

  capabilities(): Promise<Capabilities> {
    return this.call('GET', '/capabilities');
  }

  getItem(id: string): Promise<Item> {
    return this.call('GET', `/items/${encodeURIComponent(id)}`);
  }

  async recentItems(limit = 12): Promise<Item[]> {
    const page = await this.call<{ items: Item[] }>('GET', '/items', undefined, { status: 'public', limit });
    return page.items;
  }

  /** One page of items, newest `updated` first. */
  listItems(query: { status?: Item['status']; limit?: number; cursor?: string }): Promise<Page<Item>> {
    return this.call('GET', '/items', undefined, query);
  }

  /** Every published version of an item, newest first, following the cursor. */
  async versions(id: string): Promise<Version[]> {
    const all: Version[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.call<Page<Version>>('GET', `/items/${encodeURIComponent(id)}/versions`, undefined, { limit: 100, cursor });
      all.push(...page.items);
      cursor = page.page?.nextCursor ?? undefined;
    } while (cursor);
    return all;
  }

  /** What publishing this text would do, without writing anything: errors name each
   *  directive or quote the studio would refuse. */
  async preview(contentMd: string, kind: 'fragment' | 'thread'): Promise<{ errors: PreviewIssue[]; linkErrors: PreviewIssue[] }> {
    const r = await this.call<{ errors?: PreviewIssue[]; linkErrors?: PreviewIssue[] }>('POST', '/preview', { contentMd, kind });
    return { errors: r.errors ?? [], linkErrors: r.linkErrors ?? [] };
  }

  async search(q: string, limit = 8): Promise<SearchHit[]> {
    const page = await this.call<{ items: SearchHit[] }>('GET', '/search', undefined, { q, source: 'mine', limit });
    return page.items;
  }

  createDraft(kind: 'fragment' | 'thread', contentMd: string): Promise<Item> {
    return this.call('POST', '/items', { mode: 'blank', kind, contentMd });
  }

  /** A conditional edit of the working copy: a stale revision answers 409 and changes nothing. */
  updateText(id: string, contentMd: string, expectedRevision: number): Promise<Item> {
    return this.call('PATCH', `/items/${encodeURIComponent(id)}`, { contentMd, expectedRevision });
  }

  /** Uploads an image into a draft's text (`inline`), conditional on the item's revision.
   *  The studio takes png, jpg, gif, webp and svg up to 5 MB; attaching to a published
   *  item needs owner:publish, so coauthor attaches only to drafts. */
  async uploadMedia(itemId: string, expectedRevision: number, file: { name: string; mime: string; bytes: Uint8Array }, alt?: string): Promise<{ id: string; url: string; revision: number }> {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(file.bytes)], { type: file.mime }), file.name);
    form.set('itemId', itemId);
    form.set('expectedRevision', String(expectedRevision));
    form.set('inline', 'true');
    if (alt) form.set('alt', alt);
    const res = await this.fetchFn(this.url('/media'), { method: 'POST', headers: { authorization: `Bearer ${await this.token()}`, accept: 'application/json' }, body: form });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new BlygApiError(`POST /media answered ${res.status}: ${String(data.error ?? 'no detail')}`, res.status, typeof data.code === 'string' ? data.code : undefined);
    return { id: String(data.id), url: String(data.url), revision: typeof data.revision === 'number' ? data.revision : expectedRevision + 1 };
  }

  /** Publishes the working copy, conditional on its revision. Used only by a digest
   *  configured with `publish: true`. */
  publish(id: string, expectedRevision: number): Promise<{ revision: number; version: number; warning?: string }> {
    return this.call('POST', `/items/${encodeURIComponent(id)}/publish`, { expectedRevision });
  }

  /** The public page of a published thread. */
  publicUrl(id: string): string {
    return new URL(`t/${id}/`, this.blyg.origin).href;
  }

  /** Where the owner opens an item in the studio. */
  studioUrl(id: string): string {
    return new URL(`studio/edit/${id}`, this.blyg.origin).href;
  }
}
