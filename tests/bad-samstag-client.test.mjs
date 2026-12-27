import assert from 'node:assert/strict';
import test from 'node:test';
import { createBookingClient } from '../src/pages/bad-samstag/client.ts';

function sample() {
  const form = new FormData();
  for (const [name, value] of Object.entries({
    wunschtermin: '2027-01-16', wunschzeit: '14:00', name: ' Test ',
    phone: '0000000000', plz: '4800', _gotcha: '', extra: 'not forwarded',
  })) form.set(name, value);
  return form;
}

test('availability uses only the same-origin public calendar and rejects failed or malformed reads', async t => {
  const days = { '2027-01-16': ['14:00'] };
  const replies = [
    Response.json({ days }), Response.json({ days: {} }),
    Response.json({ days: { '2027-01-16': null } }), new Response(null, { status: 503 }),
  ];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/bad-samstag');
    assert.equal(options.cache, 'no-store');
    return replies.shift();
  });
  const client = createBookingClient('');
  assert.deepEqual(await client.free(), days);
  assert.deepEqual(await client.free(), {});
  await assert.rejects(client.free());
  await assert.rejects(client.free(), { status: 503 });
});

test('a lost receipt and an identical retry share an ID, changed details use a fresh ID', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/bad-samstag');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['Content-Type'], 'application/json');
    calls.push(JSON.parse(options.body));
    if (calls.length === 1) throw new Error('Timeout');
    return Response.json({ accepted: true }, { status: calls.length === 2 ? 200 : 201 });
  });
  const client = createBookingClient('?utm_source=Instagram&utm_medium=paid_social&utm_content=ignored');
  await assert.rejects(client.request(sample()), /Timeout/);
  await client.request(sample());
  const changed = sample();
  changed.set('wunschzeit', 'Flexibel');
  await client.request(changed);
  assert.match(calls[0].id, /^[a-f0-9-]{36}$/);
  assert.deepEqual(calls[0], {
    id: calls[0].id, action: 'request', name: 'Test', phone: '0000000000', plz: '4800',
    date: '2027-01-16', time: '14:00', source: 'instagram', via: 'paid_social', trap: '',
  });
  assert.deepEqual(calls[0], calls[1]);
  assert.notEqual(calls[1].id, calls[2].id);
  assert.equal(calls[2].time, 'Flexibel');
});

test('only allowlisted attribution is sent, and only explicit acceptance counts as a receipt', async t => {
  const replies = [
    new Response(null, { status: 409 }), new Response(null, { status: 429 }),
    new Response(null, { status: 503 }), Response.json({ accepted: false }), Response.json({ accepted: true }, { status: 202 }),
  ];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { source, via, trap } = JSON.parse(options.body);
    assert.deepEqual({ source, via, trap }, { source: 'direct', via: 'direct', trap: 'test' });
    return replies.shift();
  });
  const client = createBookingClient('?utm_source=unknown&utm_medium=cpc');
  const form = sample();
  form.set('_gotcha', 'test');
  for (const status of [409, 429, 503]) await assert.rejects(client.request(form), { status });
  await assert.rejects(client.request(form), /Missing confirmation/);
  await assert.rejects(client.request(form), /Missing confirmation/);
});
