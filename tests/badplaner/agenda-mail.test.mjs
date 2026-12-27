import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const build = process.env.BADPLANER_TEST_BUILD;
assert.ok(build, 'BADPLANER_TEST_BUILD must point to the compiled test tree');
const { createMail } = await import(pathToFileURL(resolve(build, 'server/agenda/mail.js')));
const { business } = await import(pathToFileURL(resolve(build, 'src/config/business.js')));
const env = { RESEND_API_KEY: 'fake-key', BADPLANER_TO: 'ignored@example.invalid', BADPLANER_CC: 'ignored@example.invalid' };
const booking = {
  id: 'bc4a8773-99f9-4202-a6ff-e3a4c9a62c7f', date: '2027-01-16', time: '14:00',
  name: 'Example Customer', phone: '070 000 00 01', plz: '8808', source: 'instagram', via: 'dm',
  status: 'pending', updatedAt: '2026-12-27T11:23:04.000Z',
};

function capture(settings = env) {
  const calls = [];
  const mail = createMail(settings, async (url, init) => {
    calls.push({ url, ...init, body: JSON.parse(init.body) });
    return Response.json({ id: 'mock-receipt' });
  });
  return { mail, calls };
}

test('login sends one eight-digit code only to the selected staff address', async () => {
  const { mail, calls } = capture();
  for (const email of [business.email, business.emailSecondary]) {
    await mail.login(email, '00123456');
    const call = calls.at(-1);
    assert.equal(call.url, 'https://api.resend.com/emails');
    assert.equal(call.method, 'POST');
    assert.ok(call.signal instanceof AbortSignal);
    assert.equal(call.headers.Authorization, 'Bearer fake-key');
    assert.deepEqual(call.body.to, [email]);
    assert.deepEqual(Object.keys(call.body).sort(), ['from', 'subject', 'text', 'to']);
    assert.equal(call.body.from, 'Badplaner <badplaner@newlivingdesign.ch>');
    assert.match(call.body.text, /00123456.*10 minuti/);
    assert.doesNotMatch(call.body.subject, /00123456/);
  }
  for (const email of ['visitor@example.invalid', business.email + ',visitor@example.invalid', business.email + '\r\nBcc: test']) {
    await assert.rejects(mail.login(email, '12345678'));
  }
  for (const code of ['1234567', '123456789', 'abcd1234', 12345678]) {
    await assert.rejects(mail.login(business.email, code));
  }
  assert.equal(calls.length, 2);
});

test('notices omit customer data, stay identical on retry, and change key on booking updates', async () => {
  const { mail, calls } = capture({ ...env, BADPLANER_FROM: 'Agenda <test@example.invalid>' });
  await mail.notify(booking);
  await mail.notify({ ...booking, notified: true });
  await mail.notify({ ...booking, time: 'Flexibel', updatedAt: '2026-12-27T11:23:04.001Z' });
  await mail.notify({ ...booking, id: 'bc4a8773-99f9-4202-a6ff-e3a4c9a62c7e' });
  const [first, retry, changed, other] = calls;
  assert.equal(calls.length, 4);
  assert.ok(first.headers['Idempotency-Key']);
  assert.deepEqual(first.headers, retry.headers);
  assert.deepEqual(first.body, retry.body);
  assert.notEqual(first.headers['Idempotency-Key'], changed.headers['Idempotency-Key']);
  assert.notEqual(first.headers['Idempotency-Key'], other.headers['Idempotency-Key']);
  assert.deepEqual(first.body.to, [business.emailSecondary, business.email]);
  assert.equal(first.body.from, 'Agenda <test@example.invalid>');
  assert.match(first.body.text, /16 gennaio 2027, ore 14:00/);
  assert.match(first.body.text, /Instagram · Messaggio privato/);
  assert.ok(first.body.text.includes('BC4A8773'));
  assert.ok(first.body.text.endsWith(business.siteUrl + '/agenda/'));
  assert.match(changed.body.text, /orario da concordare/);
  assert.doesNotMatch(changed.body.text, /14:00|Flexibel/);
  for (const sensitive of [booking.name, booking.phone, booking.plz, booking.id, 'ignored@example.invalid']) {
    assert.equal(JSON.stringify(first.body).includes(sensitive), false);
  }
});

test('internal delivery check goes to both regular recipients with a visible test label and no phone', async () => {
  const { mail, calls } = capture();
  await mail.notify({ ...booking, name: 'Prova interna NLD', phone: '0700000001' });
  assert.deepEqual(calls[0].body.to, [business.emailSecondary, business.email]);
  assert.match(calls[0].body.subject, /^PROVA NLD/);
  assert.match(calls[0].body.text, /Nessun cliente da richiamare/);
  assert.doesNotMatch(calls[0].body.text, /0700000001/);
  await mail.notify({ ...booking, name: 'Prova interna NLD' });
  assert.doesNotMatch(calls[1].body.subject, /PROVA/);
});

test('missing configuration and uncertain provider replies fail without disclosing any detail', async () => {
  const { mail, calls } = capture({});
  const neutral = { message: 'Invio email non confermato.' };
  await assert.rejects(mail.notify(booking), neutral);
  assert.equal(calls.length, 0);
  for (const send of [
    async () => { throw new Error('fake-key, code 00123456'); },
    async () => Response.json({ id: 'unexpected' }, { status: 429 }),
    async () => Response.json({ id: '  ' }),
    async () => Response.json({ error: 'fake-key' }),
    async () => new Response('not-json'),
  ]) {
    await assert.rejects(createMail(env, send).login(business.email, '00123456'), neutral);
  }
});
