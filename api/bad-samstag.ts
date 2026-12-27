import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from '@vercel/blob';
import { getVercelOidcToken } from '@vercel/oidc';
import { business } from '../src/config/business.js';
import { createAgenda, emptyAgenda, type Store, type Agenda } from '../server/agenda/handler.js';
import { createMail } from '../server/agenda/mail.js';

declare const process: { env: Record<string, string | undefined> };
const path = 'bad-samstag/2027-01.json';
const domain = new URL(business.siteUrl).hostname;
const hosts = [domain, 'www.' + domain];

export function privateCalendar(storeId: string): Store {
  const privateHost = storeId.replace(/^store_/, '').toLowerCase() + '.private.blob.vercel-storage.com';
  async function auth() {
    // Blob 2.9 otherwise falls back to BLOB_READ_WRITE_TOKEN when OIDC is unavailable.
    if (!/^(?:store_)?[a-zA-Z0-9-]+$/.test(storeId)) throw new Error('Invalid calendar store');
    const oidcToken = (await getVercelOidcToken()).trim();
    if (!oidcToken) throw new Error('Missing calendar credentials');
    return { storeId, oidcToken };
  }
  async function version() {
    try {
      const info = await head(path, await auth());
      if (!info.etag || new URL(info.url).hostname !== privateHost) {
        throw new Error('Private calendar required');
      }
      return info.etag;
    } catch (error) {
      if (error instanceof BlobNotFoundError) return null;
      throw error;
    }
  }
  return {
    async read() {
      // Read the version BEFORE the fresh body. A concurrent write invalidates this version.
      const tag = await version();
      if (!tag) return { data: emptyAgenda(), tag: null };
      const file = await get(path, { ...await auth(), access: 'private', useCache: false });
      if (!file || file.statusCode !== 200) throw new Error('Missing calendar');
      const data: Agenda = await new Response(file.stream).json();
      if (data.version !== 1 || ![data.requests, data.sessions, data.codes, data.limits].every(Array.isArray)) {
        throw new Error('Invalid calendar');
      }
      return { data, tag };
    },
    async save(data, tag) {
      try {
        await put(path, JSON.stringify(data), {
          ...await auth(), access: 'private', contentType: 'application/json', addRandomSuffix: false,
          ...(tag ? { allowOverwrite: true, ifMatch: tag } : { allowOverwrite: false }),
        });
        return true;
      } catch (error) {
        if (error instanceof BlobPreconditionFailedError || (!tag && await version())) return false;
        throw error;
      }
    },
  };
}

type Request = { method?: string; headers: Record<string, string | undefined>; body?: unknown };
type ResponseWriter = {
  setHeader: (key: string, value: string | string[]) => void;
  status: (code: number) => { json: (value: object) => void };
};

export default async function handler(req: Request, res: ResponseWriter) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const env = process.env;
  const storeId = env.AGENDA_BLOB_STORE_ID?.trim();
  const host = req.headers.host || '';
  // Never accept leads, send staff mail, or serve customer data on a branch deployment.
  if (env.VERCEL_ENV !== 'production' || !hosts.includes(host) || !storeId || !env.RESEND_API_KEY) {
    return res.status(503).json({ accepted: false });
  }
  const run = createAgenda(privateCalendar(storeId), createMail(env));
  const result = await run({
    method: req.method || '', host, origin: req.headers.origin, cookie: req.headers.cookie,
    contentType: req.headers['content-type'], body: req.body,
    ip: req.headers['x-vercel-forwarded-for']?.split(',')[0].trim() || req.headers['x-real-ip'] || 'unknown',
  });
  if (result.cookies) res.setHeader('Set-Cookie', result.cookies);
  return res.status(result.status).json(result.body);
}
