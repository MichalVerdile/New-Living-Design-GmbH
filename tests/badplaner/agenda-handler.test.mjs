import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const build = process.env.BADPLANER_TEST_BUILD;
assert.ok(build, 'BADPLANER_TEST_BUILD must point to the compiled test tree');
const { createAgenda, emptyAgenda } = await import(pathToFileURL(resolve(build, 'server/agenda/handler.js')));
const { business } = await import(pathToFileURL(resolve(build, 'src/config/business.js')));
const { email, emailSecondary: second } = business;
const host = 'agenda.example.invalid';
const date = '2027-01-09';
const minute = 60_000;
const request = (n = 1, time = '09:00') => ({
  action: 'request', id: randomUUID(), date, time, name: 'Test NLD', phone: '070000000' + n,
  plz: '4800', source: 'instagram', via: 'dm',
});
const rejected = status => ({ status, body: { accepted: false } });
const accepted = status => ({ status, body: { accepted: true } });

function fixture() {
  let now = Date.parse('2026-12-27T12:00:00Z');
  let db = emptyAgenda(), tag = null, version = 0, conflicts = 0, gate;
  const codes = [], notices = [];
  const store = {
    async read() {
      const snapshot = { data: structuredClone(db), tag };
      // Force the next two reads to observe the same version before either can save.
      if (gate) {
        if (++gate.reads === 1) await gate.promise;
        else { gate.resolve(); gate = undefined; }
      }
      return snapshot;
    },
    async save(data, previous) {
      if (tag !== previous) { conflicts++; return false; }
      db = structuredClone(data);
      tag = String(++version);
      return true;
    },
  };
  const mail = {
    async login(address, code) { codes.push({ email: address, code }); },
    async notify(row) { notices.push(structuredClone(row)); },
  };
  const run = createAgenda(store, mail, () => new Date(now));
  const post = (body, cookie = '', options = {}) => run({
    method: 'POST', ip: '192.0.2.1', host, origin: 'https://' + host,
    contentType: 'application/json; charset=utf-8', cookie, body, ...options,
  });
  async function challenge(address = email) {
    const result = await post({ action: 'login', email: address });
    assert.equal(result.status, 202);
    assert.deepEqual(result.body, {});
    assert.match(result.cookies[0], /^__Host-nld-code=.+; Path=\/; Max-Age=600; Secure; HttpOnly; SameSite=Strict$/);
    const sent = codes.at(-1);
    assert.equal(sent.email, address);
    assert.match(sent.code, /^\d{8}$/);
    return { body: { action: 'verify', ...sent }, cookie: result.cookies[0].split(';')[0] };
  }
  async function login(address = email) {
    const { body, cookie } = await challenge(address);
    const result = await post(body, cookie);
    assert.equal(result.status, 200);
    assert.equal(result.body.email, address);
    assert.deepEqual(Object.keys(result.body).sort(), ['days', 'email', 'requests']);
    assert.match(result.cookies[0], /^__Host-nld-agenda=.+; Path=\/; Max-Age=43200; Secure; HttpOnly; SameSite=Strict$/);
    assert.match(result.cookies[1], /^__Host-nld-code=; .*Max-Age=0;/);
    return result.cookies[0].split(';')[0];
  }
  return {
    run, post, login, challenge, store, mail, codes, notices,
    get data() { return db; },
    get conflicts() { return conflicts; },
    advance(ms) { now += ms; },
    pairReads() { gate = { ...Promise.withResolvers(), reads: 0 }; },
  };
}

test('only same-origin JSON writes are accepted and all staff actions require a valid session', async () => {
  const f = fixture();
  for (const origin of [undefined, 'http://' + host, 'https://' + host + '.invalid']) {
    assert.deepEqual(await f.post(request(), '', { origin }), rejected(403));
  }
  assert.deepEqual(await f.post(request(), '', { method: 'PUT' }), rejected(405));
  assert.deepEqual(await f.post(request(), '', { contentType: 'text/plain' }), rejected(415));
  for (const value of [null, [], 'request', { ...request(), extra: 'x'.repeat(2048) }]) {
    assert.deepEqual(await f.post(value), rejected(400));
  }
  for (const action of ['list', 'manual', 'confirm', 'release', 'notify', 'cancel']) {
    for (const cookie of ['', '__Host-nld-agenda=invalid']) {
      assert.deepEqual(await f.post({ ...request(), action }, cookie), rejected(401));
    }
  }
  assert.deepEqual(f.data, emptyAgenda());
  assert.equal(f.notices.length, 0);
});

test('unknown staff addresses get a neutral reply and no message or valid code', async () => {
  const f = fixture();
  const address = 'outsider@example.invalid';
  const result = await f.post({ action: 'login', email: address });
  assert.equal(result.status, 202);
  assert.deepEqual(result.body, {});
  assert.match(result.cookies[0], /^__Host-nld-code=/);
  assert.deepEqual(f.codes, []);
  assert.deepEqual(f.data.codes, []);
  assert.deepEqual(await f.post({ action: 'verify', email: address, code: '12345678' }, result.cookies[0]), rejected(401));
});

test('both staff addresses get independent codes but rapid repeats get 202 without further mail', async () => {
  const f = fixture();
  for (const address of [email, second, 'unknown@example.invalid']) {
    for (let n = 0; n < 2; n++) {
      const result = await f.post({ action: 'login', email: address });
      assert.equal(result.status, 202);
      assert.deepEqual(result.body, {});
    }
  }
  assert.deepEqual(f.codes.map(c => c.email), [email, second]);
  assert.deepEqual(f.data.codes.map(c => c.email), [email, second]);
});

test('a code belongs to one browser and address, even simultaneous verification succeeds just once', async () => {
  const f = fixture();
  const { body, cookie } = await f.challenge();
  assert.deepEqual(await f.post(body), rejected(401));
  assert.deepEqual(await f.post(body, cookie + 'wrong'), rejected(401));
  assert.deepEqual(await f.post({ ...body, email: second }, cookie), rejected(401));
  f.pairReads();
  const replies = await Promise.all([f.post(body, cookie), f.post(body, cookie)]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 401]);
  assert.ok(f.conflicts > 0);
  assert.equal(f.data.codes.length, 0);
  assert.equal(f.data.sessions.length, 1);
  assert.deepEqual(await f.post(body, cookie), rejected(401));
});

test('login limits, failed attempts and code expiry use the injected clock', async () => {
  const f = fixture();
  const first = await f.challenge();
  const wrong = { ...first.body, code: first.body.code === '00000000' ? '11111111' : '00000000' };
  for (let n = 0; n < 5; n++) assert.deepEqual(await f.post(wrong, first.cookie), rejected(401));
  assert.deepEqual(await f.post(first.body, first.cookie), rejected(401));
  const login = { action: 'login', email };
  assert.equal((await f.post(login)).status, 202);
  assert.equal(f.codes.length, 1);
  f.advance(minute);
  const expiring = await f.challenge();
  f.advance(10 * minute);
  assert.deepEqual(await f.post(expiring.body, expiring.cookie), rejected(401));
  for (let n = 0; n < 3; n++) { await f.challenge(); f.advance(minute); }
  assert.equal((await f.post(login)).status, 202);
  assert.equal(f.codes.length, 5);
  f.advance(46 * minute);
  await f.challenge();
});

test('logout revokes only the selected operator and a second session expires after twelve hours', async () => {
  const f = fixture();
  const a = await f.login(), b = await f.login(second);
  const list = { action: 'list' };
  assert.equal((await f.post(list, a)).body.email, email);
  const out = await f.post({ action: 'logout' }, a);
  assert.equal(out.status, 200);
  assert.equal(out.cookies.length, 2);
  for (const cookie of out.cookies) assert.match(cookie, /Max-Age=0;/);
  assert.deepEqual(await f.post(list, a), rejected(401));
  f.advance(720 * minute - 1);
  assert.equal((await f.post(list, b)).body.email, second);
  f.advance(1);
  assert.deepEqual(await f.post(list, b), rejected(401));
  assert.deepEqual(await f.post({ ...request(), action: 'manual' }, b), rejected(401));
});

test('two concurrent customers get one slot, one notice and a private, idempotent response', async () => {
  const f = fixture();
  const inputs = [request(), request(2)];
  f.pairReads();
  const replies = await Promise.all(inputs.map(data => f.post(data)));
  assert.ok(f.conflicts > 0);
  const index = replies.findIndex(r => r.status === 201);
  assert.deepEqual(replies[index], accepted(201));
  assert.deepEqual(replies[1 - index], rejected(409));
  assert.deepEqual(await f.post(inputs[index]), accepted(200));
  assert.deepEqual(await f.post({ ...inputs[index], name: 'Changed' }), rejected(409));
  assert.equal(f.data.requests.length, 1);
  assert.equal(f.data.requests[0].id, inputs[index].id);
  assert.equal(f.notices.length, 1);
  assert.equal(f.data.limits.length, 1);
  const cookie = await f.login();
  const desk = await f.post({ action: 'list' }, cookie);
  assert.deepEqual(desk.body.requests, f.data.requests);
  assert.deepEqual(desk.body.days[date], ['11:00']);
  assert.deepEqual(await f.run({ method: 'GET', host, cookie }), { status: 200, body: { days: desk.body.days } });
});

test('simultaneous retries of one form create one record and send one notification', async () => {
  const f = fixture();
  const input = request();
  f.pairReads();
  const replies = await Promise.all([f.post(input), f.post(input)]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 201]);
  assert.ok(f.conflicts > 0);
  assert.equal(f.data.requests.length, 1);
  assert.equal(f.data.limits.length, 1);
  const row = f.data.requests[0];
  assert.equal(row.notified, true);
  assert.deepEqual(f.notices.map(n => n.id), [input.id]);
});

test('both staff can manage the same agenda but stale changes cannot overwrite the other operator', async () => {
  const f = fixture();
  const a = await f.login(), b = await f.login(second);
  const input = request();
  assert.deepEqual(await f.post(input), accepted(201));
  const update = { id: input.id, previous: f.data.requests[0].updatedAt };
  assert.equal((await f.post({ ...update, action: 'release' }, a)).status, 200);
  assert.equal(f.data.requests[0].updatedBy, email);
  assert.deepEqual(await f.post({ ...update, action: 'cancel' }, b), rejected(409));
  const confirm = { ...update, action: 'confirm', time: '11:00', previous: f.data.requests[0].updatedAt, updatedBy: email };
  assert.equal((await f.post(confirm, b)).status, 200);
  assert.equal(f.data.requests[0].updatedBy, second);
  assert.equal(f.data.requests[0].time, '11:00');
  assert.equal(f.data.requests[0].status, 'confirmed');
  const manual = { ...request(2), action: 'manual', source: 'whatsapp', updatedBy: second };
  assert.deepEqual(await f.post(manual, a), accepted(201));
  assert.equal(f.data.requests[1].updatedBy, email);
  assert.equal(f.data.requests[1].status, 'confirmed');
  assert.equal((await f.post({ action: 'list' }, b)).body.days[date], undefined);
  assert.equal((await f.post({ ...update, action: 'cancel', previous: f.data.requests[0].updatedAt }, a)).status, 200);
  assert.deepEqual((await f.post({ action: 'list' }, b)).body.days[date], ['11:00']);
});

test('a failed notice leaves the slot held and can be retried by the team', async t => {
  const f = fixture();
  t.mock.method(console, 'error', () => {});
  const notify = f.mail.notify;
  let attempts = 0;
  f.mail.notify = async () => { attempts++; throw new Error('private failure'); };
  assert.deepEqual(await f.post(request()), accepted(201));
  assert.equal(attempts, 2);
  const row = f.data.requests[0];
  assert.equal(row.notified, false);
  assert.deepEqual(await f.post(request(2)), rejected(409));
  const cookie = await f.login();
  const retry = { action: 'notify', id: row.id, previous: row.updatedAt };
  assert.deepEqual(await f.post(retry, cookie), rejected(503));
  f.mail.notify = notify;
  assert.equal((await f.post(retry, cookie)).status, 200);
  assert.equal(f.data.requests[0].notified, true);
  assert.deepEqual(await f.post(retry, cookie), rejected(409));
  assert.equal(f.notices.length, 1);
});

test('form limits count only new submissions and Zurich midnight closes the day', async () => {
  const f = fixture();
  const first = request(1, 'Flexibel');
  assert.deepEqual(await f.post(first), accepted(201));
  for (const n of [2, 3]) assert.deepEqual(await f.post(request(n, 'Flexibel')), accepted(201));
  assert.deepEqual(await f.post(first), accepted(200));
  assert.deepEqual(await f.post(request(4)), rejected(429));
  assert.equal(f.data.requests.length, 3);
  f.advance(60 * minute);
  assert.deepEqual(await f.post(request(4)), accepted(201));
  f.advance(Date.parse('2027-01-08T23:00:00Z') - Date.parse('2026-12-27T13:00:00Z'));
  assert.equal((await f.run({ method: 'GET', host })).body.days[date], undefined);
  assert.deepEqual(await f.post(request(5, '11:00')), rejected(409));
});

test('persistent store conflicts never acknowledge a booking or send mail', async () => {
  const f = fixture();
  f.store.save = async () => false;
  assert.deepEqual(await f.post(request()), rejected(503));
  assert.equal(f.data.requests.length, 0);
  assert.equal(f.notices.length, 0);
});
