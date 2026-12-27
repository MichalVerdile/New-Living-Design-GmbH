import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const build = process.env.BADPLANER_TEST_BUILD;
assert.ok(build, 'BADPLANER_TEST_BUILD must point to the compiled test tree');
const { days, reserve, manage } = await import(pathToFileURL(resolve(build, 'server/agenda/bookings.js')));
const now = new Date('2026-12-27T12:00:00Z');
const date = '2027-01-09';
const input = (overrides = {}) => ({
  id: randomUUID(), name: 'Test NLD', phone: '070 000 00 01', plz: '4800',
  date, time: '09:00', source: 'google', via: 'cpc', trap: '', ...overrides,
});
const change = (rows, row, action, time) =>
  manage(rows, { id: row.id, previous: row.updatedAt, action, time }, now);

test('a retry of the same request is idempotent even when the requested time is held', () => {
  const rows = [];
  const data = input({ name: ' Élodie Test ', status: 'confirmed', notified: true });
  const { row, created } = reserve(rows, data, now, false);
  assert.equal(created, true);
  assert.equal(row.name, 'Élodie Test');
  assert.equal(row.status, 'pending');
  assert.equal(row.notified, false);
  assert.equal(row.createdAt, now.toISOString());
  assert.deepEqual(reserve(rows, { ...data, phone: '+41 70 000 00 01' }, now, false), { row, created: false });
  for (const edits of [{ name: 'Other' }, { plz: '5000' }, { phone: '0700000002' }, { time: '11:00' }]) {
    assert.throws(() => reserve(rows, { ...data, ...edits }, now, false), { status: 409 });
  }
  assert.throws(() => reserve(rows, input({ phone: '0700000002' }), now, false), { status: 409 });
  assert.equal(rows.length, 1);
  assert.deepEqual(days(rows, now), {
    [date]: ['11:00'],
    '2027-01-16': ['09:00', '11:00', '14:00', '16:00'],
    '2027-01-23': ['09:00', '11:00', '14:00', '16:00'],
  });
});

test('one active booking per Swiss number across channels and dates, even for flexible requests', () => {
  const rows = [];
  const { row } = reserve(rows, input({ time: 'Flexibel' }), now, false);
  for (const phone of ['+41 (0)70 000 00 01', '0041 70-000-00-01', '41700000001', '700000001', '070.000.00.01']) {
    const data = input({ date: '2027-01-23', source: 'instagram', via: 'dm', phone });
    assert.throws(() => reserve(rows, data, now, false), { status: 429 });
  }
  change(rows, row, 'confirm', '11:00');
  assert.throws(() => reserve(rows, input({ source: 'whatsapp' }), now, true), { status: 429 });
  change(rows, row, 'cancel');
  assert.equal(reserve(rows, input(), now, false).created, true);
});

test('manual reservations must have a time and are immediately confirmed with phone attribution', () => {
  const rows = [];
  assert.throws(() => reserve(rows, input({ source: 'phone', time: 'Flexibel' }), now, true), { status: 400 });
  const { row } = reserve(rows, input({ source: undefined }), now, true);
  assert.deepEqual([row.status, row.source, row.via], ['confirmed', 'phone', 'manual']);
  assert.throws(() => change(rows, row, 'release'), { status: 409 });
  assert.throws(() => reserve(rows, input({ phone: '0700000002' }), now, false), { status: 409 });
  change(rows, row, 'cancel');
  assert.deepEqual(days(rows, now)[date], ['09:00', '11:00']);
  assert.throws(() => change(rows, row, 'confirm'), { status: 409 });
});

test('manual sources are restricted and staff identity is never taken from booking data', () => {
  for (const source of ['phone', 'whatsapp', 'facebook', 'instagram', 'tiktok']) {
    const { row } = reserve([], input({ source, updatedBy: 'spoofed' }), now, true);
    assert.deepEqual([row.source, row.via, row.updatedBy], [source, 'manual', undefined]);
  }
  for (const source of [null, '', 'google', 'direct', 'WhatsApp', ['facebook']]) {
    assert.throws(() => reserve([], input({ source }), now, true), { status: 400 });
  }
  assert.throws(() => reserve([], input({ source: 'whatsapp' }), now, false), { status: 400 });
});

test('a flexible request needs an explicit available time, a full date cannot accept new requests', () => {
  const rows = [];
  const { row } = reserve(rows, input({ time: 'Flexibel' }), now, false);
  assert.deepEqual(days(rows, now)[date], ['09:00', '11:00']);
  const fixed = reserve(rows, input({ phone: '0700000002' }), now, false).row;
  assert.throws(() => change(rows, row, 'confirm'), { status: 400 });
  assert.throws(() => change(rows, row, 'confirm', '14:00'), { status: 400 });
  assert.throws(() => change(rows, row, 'confirm', '09:00'), { status: 409 });
  assert.equal(row.time, 'Flexibel');
  change(rows, row, 'confirm', '11:00');
  assert.equal(days(rows, now)[date], undefined);
  assert.throws(() => reserve(rows, input({ phone: '0700000003', time: 'Flexibel' }), now, false), { status: 409 });
  change(rows, fixed, 'confirm');
  assert.equal(fixed.status, 'confirmed');
});

test('release retains the request, stale changes fail and notify only validates', () => {
  const rows = [];
  const { row } = reserve(rows, input(), now, false);
  const before = { ...row };
  assert.deepEqual(change(rows, row, 'notify'), before);
  assert.deepEqual(row, before);
  change(rows, row, 'release');
  assert.ok(row.updatedAt > before.updatedAt);
  assert.deepEqual(row, { ...before, time: 'Flexibel', updatedAt: row.updatedAt });
  assert.deepEqual(days(rows, now)[date], ['09:00', '11:00']);
  assert.throws(() => change(rows, before, 'cancel'), { status: 409 });
  assert.throws(() => change(rows, row, 'release'), { status: 409 });
  change(rows, row, 'confirm', '11:00');
  assert.deepEqual(days(rows, now)[date], ['09:00']);
  row.notified = true;
  assert.throws(() => change(rows, row, 'notify'), { status: 409 });
});

test('invalid data, spoofed sources and invalid actions never modify the agenda', () => {
  const rows = [];
  for (const edits of [
    { id: 'wrong' }, { id: '00000000-0000-1000-8000-000000000000' }, { name: ' ' }, { name: 'a\nb' },
    { name: 'a'.repeat(91) }, { phone: '123' }, { phone: 'a0700000001' }, { phone: 700000001 },
    { plz: '0123' }, { plz: 4800 }, { date: '2027-01-10' }, { time: '14:00' }, { trap: 'bot' },
    { via: 'manual' }, { source: 'phone' }, { source: ['google'] }, { via: 'unknown' },
  ]) assert.throws(() => reserve(rows, input(edits), now, false), { status: 400 });
  assert.deepEqual(rows, []);
  const { row } = reserve(rows, input({ source: 'direct', via: 'direct' }), now, false);
  const before = { ...row };
  assert.throws(() => change(rows, row, 'delete'), { status: 400 });
  assert.throws(() => change(rows, row, 'confirm', '11:00'), { status: 400 });
  assert.deepEqual(rows, [before]);
});

test('Swiss midnight closes the day without expiring existing requests', () => {
  const rows = [];
  const { row } = reserve(rows, input(), now, false);
  const midnight = new Date('2027-01-08T23:00:00Z');
  assert.equal(days(rows, midnight)[date], undefined);
  assert.throws(() => reserve(rows, input({ phone: '0700000002', time: '11:00' }), midnight, false), { status: 409 });
  assert.throws(() => manage(rows, { action: 'confirm', id: row.id, previous: row.updatedAt }, midnight), { status: 409 });
  assert.equal(row.status, 'pending');
});
