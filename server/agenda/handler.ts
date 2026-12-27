import { business } from '../../src/config/business.js';
import { AgendaError, days, manage, reserve, type Booking } from './bookings.js';
import type { createMail } from './mail.js';

const staff: readonly string[] = [business.email, business.emailSecondary];
const minute = 60_000;
const authCookie = '__Host-nld-agenda';
const codeCookie = '__Host-nld-code';

type Code = { email: string; browser: string; digest: string; tries: number; until: number };
export type Agenda = {
  version: 1;
  requests: Booking[];
  codes: Code[];
  sessions: { email: string; digest: string; until: number }[];
  limits: { key: string; at: number }[];
};
export type Store = {
  read: () => Promise<{ data: Agenda; tag: string | null }>;
  save: (data: Agenda, tag: string | null) => Promise<boolean>;
};
export const emptyAgenda = (): Agenda => ({ version: 1, requests: [], codes: [], sessions: [], limits: [] });
export type Input = { method: string; host: string; origin?: string; ip: string; cookie?: string; contentType?: string; body?: unknown };
type Result = { status: number; body: object; cookies?: string[] };
type Mail = ReturnType<typeof createMail>;

function fail(status: number): never { throw new AgendaError(status); }
function token() { return crypto.randomUUID() + crypto.randomUUID(); }
async function hash(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
}
function otp() {
  let n: number;
  do { n = crypto.getRandomValues(new Uint32Array(1))[0]; } while (n >= 4_200_000_000);
  return String(n % 100_000_000).padStart(8, '0');
}
function cookie(key: string, value: string, age: number) {
  return key + '=' + value + '; Path=/; Max-Age=' + age + '; Secure; HttpOnly; SameSite=Strict';
}

function cleanup(db: Agenda, time: number) {
  db.limits = db.limits.filter(r => r.at > time - 60 * minute);
  db.codes = db.codes.filter(c => c.until > time && c.tries > 0);
  db.sessions = db.sessions.filter(s => s.until > time && staff.includes(s.email));
}

function desk(db: Agenda, now: Date, email: string) {
  return { days: days(db.requests, now), requests: db.requests, email };
}

export function createAgenda(store: Store, mail: Mail, clock = () => new Date()) {
  // Ten appointments. Every writer first reads the store version, then saves conditionally.
  // A failed precondition reruns every check, including login and slot ownership.
  async function change<T>(update: (db: Agenda, now: Date) => T): Promise<T> {
    for (let n = 0; n < 5; n++) {
      const { data, tag } = await store.read();
      const now = clock();
      cleanup(data, now.getTime());
      const result = update(data, now);
      if (await store.save(data, tag)) return result;
    }
    fail(503);
  }

  async function alertStaff(row: Booking) {
    if (row.notified || row.status === 'cancelled') return true;
    try {
      try { await mail.notify(row); } catch { await mail.notify(row); }
      await change(db => {
        const current = db.requests.find(r => r.id === row.id);
        if (current) current.notified = true;
      });
      return true;
    } catch {
      // Keep the reservation. A failed notification remains visible and retryable by staff.
      console.error('[agenda] Notification pending');
      return false;
    }
  }

  async function run(req: Input): Promise<Result> {
    if (req.method === 'GET') {
      const { data } = await store.read();
      return { status: 200, body: { days: days(data.requests, clock()) } };
    }
    if (req.method !== 'POST') fail(405);
    if (!req.host || req.origin !== 'https://' + req.host) fail(403);
    if (req.contentType?.split(';')[0].trim().toLowerCase() !== 'application/json') fail(415);
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || JSON.stringify(req.body).length > 2048) fail(400);
    const body = req.body as Record<string, unknown>;
    const action = body.action;
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const cookies = (req.cookie || '').split(/;\s*/);
    const get = (key: string) => cookies.find(s => s.startsWith(key + '='))?.slice(key.length + 1) || '';
    const session = await hash(get(authCookie));

    if (action === 'login') {
      const previous = get(codeCookie);
      const nonce = /^[0-9a-f-]{72}$/.test(previous) ? previous : token();
      const code = otp();
      const browser = await hash(nonce);
      const digest = await hash(nonce + ':' + email + ':' + code);
      if (staff.includes(email)) {
        const send = await change((db, now) => {
          const key = 'login:' + email;
          const recent = db.limits.filter(r => r.key === key);
          if (recent.length >= 5 || recent.some(r => r.at > now.getTime() - minute)) return false;
          db.limits.push({ key, at: now.getTime() });
          db.codes = db.codes.filter(c => c.browser !== browser);
          db.codes.push({ email, browser, digest, tries: 5, until: now.getTime() + 10 * minute });
          return true;
        });
        if (send) await mail.login(email, code);
      }
      return { status: 202, body: {}, cookies: [cookie(codeCookie, nonce, 600)] };
    }
    if (action === 'verify') {
      const nonce = get(codeCookie);
      if (!nonce || !staff.includes(email) || typeof body.code !== 'string' || !/^\d{8}$/.test(body.code)) fail(401);
      const browser = await hash(nonce);
      const digest = await hash(nonce + ':' + email + ':' + body.code);
      const secret = token();
      const next = await hash(secret);
      const result = await change((db, now) => {
        const challenge = db.codes.find(c => c.email === email && c.browser === browser);
        if (!challenge) fail(401);
        challenge.tries--;
        if (challenge.digest !== digest) return null;
        db.codes = db.codes.filter(c => c !== challenge);
        db.sessions = db.sessions.filter(s => s.digest !== session);
        db.sessions.push({ email, digest: next, until: now.getTime() + 12 * 60 * minute });
        return desk(db, now, email);
      });
      if (!result) fail(401);
      return { status: 200, body: result, cookies: [cookie(authCookie, secret, 43200), cookie(codeCookie, '', 0)] };
    }
    if (action === 'logout') {
      if (get(authCookie)) await change(db => {
        db.sessions = db.sessions.filter(s => s.digest !== session);
      });
      return { status: 200, body: {}, cookies: [cookie(authCookie, '', 0), cookie(codeCookie, '', 0)] };
    }
    function user(db: Agenda, now: Date) {
      const current = db.sessions.find(s => s.digest === session && s.until > now.getTime());
      if (!current || !staff.includes(current.email)) fail(401);
      return current.email;
    }
    if (action !== 'request' && !get(authCookie)) fail(401);
    if (action === 'list') {
      const { data } = await store.read();
      const now = clock();
      return { status: 200, body: desk(data, now, user(data, now)) };
    }
    if (action === 'request' || action === 'manual') {
      const manual = action === 'manual';
      const key = 'form:' + await hash(req.ip + ':' + clock().toISOString().slice(0, 10));
      const { row, created } = await change((db, now) => {
        const operator = manual ? user(db, now) : undefined;
        const res = reserve(db.requests, body, now, manual);
        if (res.created && !manual) {
          if (db.limits.filter(r => r.key === key).length >= 3 ||
              db.limits.filter(r => r.key.startsWith('form:')).length >= 30) fail(429);
          db.limits.push({ key, at: now.getTime() });
        }
        if (res.created && operator) res.row.updatedBy = operator;
        return res;
      });
      if (created) await alertStaff(row);
      return { status: created ? 201 : 200, body: { accepted: true } };
    }
    const row = await change((db, now) => {
      const operator = user(db, now);
      const record = manage(db.requests, body, now);
      if (action !== 'notify') record.updatedBy = operator;
      return record;
    });
    if (action === 'notify' && !(await alertStaff(row))) fail(503);
    return { status: 200, body: {} };
  }

  return async (req: Input): Promise<Result> => {
    try { return await run(req); } catch (error) {
      const status = error instanceof AgendaError ? error.status : 503;
      return { status, body: { accepted: false } };
    }
  };
}
