import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const build = process.env.BADPLANER_TEST_BUILD;
assert.ok(build, 'BADPLANER_TEST_BUILD must point to the compiled test tree');
const storeId = 'store_TestAgenda';
const host = 'testagenda.private.blob.vercel-storage.com';
const path = 'bad-samstag/2027-01.json';

// Exercise the installed SDK, replacing its credential provider and HTTP transport before import.
const mocks = new Map([
  ['@vercel/blob', import.meta.resolve('@vercel/blob')],
  ['@vercel/oidc', 'data:text/javascript,export async function getVercelOidcToken(){return process.env.MOCK_OIDC}'],
  ['undici', 'data:text/javascript,export const fetch=(...args)=>globalThis.fetch(...args)'],
]);
const hooks = registerHooks({
  resolve(name, context, next) {
    return mocks.has(name) ? { url: mocks.get(name), shortCircuit: true } : next(name, context);
  },
});
const { privateCalendar, default: handler } = await import(pathToFileURL(resolve(build, 'api/bad-samstag.js')));
hooks.deregister();

function setup(t) {
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = {
    VERCEL_ENV: 'production', RESEND_API_KEY: 'test', VERCEL_BLOB_RETRIES: '0',
    AGENDA_BLOB_STORE_ID: storeId, MOCK_OIDC: 'oidc-1',
    BLOB_STORE_ID: 'store_other', BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_other_test',
  };
  const calls = [];
  let data;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    calls.push({ url, headers: new Headers(init.headers) });
    process.env.MOCK_OIDC = 'oidc-' + (calls.length + 1);
    if (url.hostname === host) return Response.json(data);
    if (init.method === 'PUT') data = JSON.parse(init.body);
    if (!data) return Response.json({ error: { code: 'not_found' } }, { status: 404 });
    return Response.json({ url: 'https://' + host + '/' + path, etag: 'v1' });
  });
  return calls;
}

test('an empty private store, reads and conditional writes all use refreshed OIDC on the agenda store', async t => {
  const calls = setup(t);
  const calendar = privateCalendar(storeId);
  const empty = await calendar.read();
  assert.equal(empty.tag, null);
  assert.equal(await calendar.save(empty.data, null), true);
  const snapshot = await calendar.read();
  assert.deepEqual(snapshot, { data: empty.data, tag: 'v1' });
  assert.equal(await calendar.save(snapshot.data, snapshot.tag), true);
  assert.equal(calls.length, 5);
  for (const [i, { headers }] of calls.entries()) {
    assert.equal(headers.get('authorization'), 'Bearer oidc-' + (i + 1));
    if (i !== 3) assert.equal(headers.get('x-vercel-blob-store-id'), 'TestAgenda');
  }
  assert.equal(calls[3].url.href, 'https://' + host + '/' + path + '?cache=0');
  assert.equal(calls[1].headers.get('x-vercel-blob-access'), 'private');
  assert.equal(calls[1].headers.get('x-allow-overwrite'), '0');
  assert.equal(calls[4].headers.get('x-if-match'), 'v1');
});

test('missing OIDC or store configuration, previews and other hosts cannot use fallback credentials', async t => {
  const calls = setup(t);
  const status = (hostname = 'newlivingdesign.ch') => handler({ method: 'GET', headers: { host: hostname } }, {
    setHeader() {}, status(code) { return { json: () => code }; },
  });
  assert.equal(await status('preview.example.invalid'), 503);
  process.env.VERCEL_ENV = 'preview';
  assert.equal(await status(), 503);
  process.env.VERCEL_ENV = 'production';
  delete process.env.AGENDA_BLOB_STORE_ID;
  assert.equal(await status(), 503);
  process.env.AGENDA_BLOB_STORE_ID = storeId;
  process.env.MOCK_OIDC = ' ';
  assert.equal(await status(), 503);
  assert.equal(calls.length, 0);
  process.env.MOCK_OIDC = 'oidc-restored';
  assert.equal(await status(), 200);
  assert.equal(calls[0].headers.get('x-vercel-blob-store-id'), 'TestAgenda');
});
