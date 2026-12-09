// The app's own authentication (design §3.4, §8). Two shapes, one session cookie:
//
// - **Host mode** (a VM): a password, from COAUTHOR_PASSWORD_HASH (scrypt, made by
//   `npm run hash-password`) or COAUTHOR_PASSWORD. The host's own gate (exe.dev's login)
//   stays in front; the exe.dev policy requires the app to authenticate as well.
// - **Local mode** (the owner's machine): no password. The server binds 127.0.0.1 and
//   prints a URL with a one-time token in its fragment; the page trades it for the
//   session cookie (the Jupyter pattern). The Host header must be loopback, which defeats
//   DNS rebinding.
//
// The cookie is `<expiry>.<hmac>`, keyed by a secret kept in the data directory and by the
// password itself, so changing the password signs everyone out. Every state-changing
// request must come from the app's own origin (Origin, else Sec-Fetch-Site).
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage } from 'node:http';

const COOKIE = 'coauthor_session';
const HOST_DAYS = 30;
const LOCAL_DAYS = 1;

export function hashPassword(password: string, salt = randomBytes(16).toString('base64url')): string {
  return `scrypt$${salt}$${scryptSync(password, salt, 32).toString('base64url')}`;
}

function checkHash(password: string, stored: string): boolean {
  const [scheme, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const got = scryptSync(password, salt, 32);
  const want = Buffer.from(hash, 'base64url');
  return want.length === got.length && timingSafeEqual(got, want);
}

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export type AuthOptions = {
  mode: 'host' | 'local';
  dataDir: string;
  /** Host mode: the stored hash, or a plain password (hashed in memory at start). */
  passwordHash?: string;
  password?: string;
  /** Local mode: the port the server listens on, for the Host check. */
  port?: number;
  now?: () => number;
};

export class Auth {
  readonly mode: 'host' | 'local';
  private secret: Buffer;
  private hash?: string;
  /** Local mode's one-time token; cleared once used. */
  private oneTime?: string;
  private failures: number[] = [];
  private now: () => number;

  private opts: AuthOptions;
  constructor(opts: AuthOptions) {
    this.opts = opts;
    this.mode = opts.mode;
    this.now = opts.now ?? Date.now;
    const path = join(opts.dataDir, 'session-secret');
    if (!existsSync(path)) {
      mkdirSync(opts.dataDir, { recursive: true, mode: 0o700 });
      writeFileSync(path, randomBytes(32).toString('base64url'), { mode: 0o600 });
    }
    this.secret = Buffer.from(readFileSync(path, 'utf8').trim(), 'base64url');
    this.hash = opts.passwordHash || (opts.password ? hashPassword(opts.password) : undefined);
    if (this.mode === 'local') this.oneTime = randomBytes(24).toString('base64url');
  }

  /** Host mode with no password set: the app refuses every session. */
  get configured(): boolean {
    return this.mode === 'local' || Boolean(this.hash);
  }

  /** Local mode: the token to put in the URL the owner opens. */
  get startToken(): string | undefined {
    return this.oneTime;
  }

  private sign(expiry: number): string {
    return createHmac('sha256', this.secret).update(`${expiry}.${this.hash ?? 'local'}`).digest('base64url');
  }

  private cookieFor(days: number): string {
    const expiry = this.now() + days * 86400_000;
    const secure = this.mode === 'host' ? '; Secure' : '';
    return `${COOKIE}=${expiry}.${this.sign(expiry)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86400}${secure}`;
  }

  clearCookie(): string {
    return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${this.mode === 'host' ? '; Secure' : ''}`;
  }

  /** True when the request carries a valid session. */
  check(req: IncomingMessage): boolean {
    const raw = (req.headers.cookie ?? '').split(/;\s*/).find(c => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    if (!raw) return false;
    const [exp, mac] = raw.split('.');
    const expiry = Number(exp);
    if (!Number.isFinite(expiry) || expiry < this.now() || !mac) return false;
    return safeEqual(mac, this.sign(expiry));
  }

  /** Host mode: a password attempt. Returns the cookie on success. At most 10 failures a
   *  minute are considered; beyond that every attempt fails until the minute passes. */
  login(password: string): string | null {
    if (this.mode !== 'host' || !this.hash) return null;
    const minuteAgo = this.now() - 60_000;
    this.failures = this.failures.filter(t => t > minuteAgo);
    if (this.failures.length >= 10) return null;
    if (checkHash(password, this.hash)) return this.cookieFor(HOST_DAYS);
    this.failures.push(this.now());
    return null;
  }

  /** Local mode: trades the one-time token for a session, once. */
  redeem(token: string): string | null {
    if (this.mode !== 'local' || !this.oneTime || !safeEqual(token, this.oneTime)) return null;
    this.oneTime = undefined;
    return this.cookieFor(LOCAL_DAYS);
  }

  /** Local mode: the Host header must name the loopback interface on our port. */
  hostAllowed(req: IncomingMessage): boolean {
    if (this.mode !== 'local') return true;
    const host = (req.headers.host ?? '').toLowerCase();
    const port = this.opts.port;
    return [`127.0.0.1:${port}`, `localhost:${port}`].includes(host);
  }

  /** A state-changing request must come from the app's own pages. */
  sameOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    const host = req.headers.host;
    if (origin) {
      try {
        return new URL(origin).host === host;
      } catch {
        return false;
      }
    }
    return req.headers['sec-fetch-site'] === 'same-origin';
  }
}

if (import.meta.main) {
  // npm run hash-password   reads the password from stdin (so it stays out of shell
  // history) and prints COAUTHOR_PASSWORD_HASH for the host's .env.
  let input = '';
  process.stdin.setEncoding('utf8');
  if (process.stdin.isTTY) process.stderr.write('Password (then Enter, then Ctrl-D): ');
  process.stdin.on('data', d => (input += d));
  process.stdin.on('end', () => {
    const pw = input.replace(/\r?\n$/, '');
    if (!pw) {
      console.error('no password given');
      process.exit(2);
    }
    console.log(`COAUTHOR_PASSWORD_HASH=${hashPassword(pw)}`);
  });
}
