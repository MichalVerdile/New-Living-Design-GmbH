import assert from 'node:assert/strict';
import test from 'node:test';
import { availableDays, dayLabel, fullyBooked, saturdays, validWish, wishTimes } from '../src/pages/bad-samstag/dates.ts';

test('Bad-Samstag dates and Swiss labels', () => {
  assert.deepEqual(saturdays.map(dayLabel), ['9. Januar 2027', '16. Januar 2027', '23. Januar 2027']);
});

test('Only the last two Saturdays offer afternoon appointments', () => {
  assert.deepEqual(wishTimes('2027-01-09'), ['09:00', '11:00']);
  for (const day of ['2027-01-16', '2027-01-23']) {
    assert.deepEqual(wishTimes(day), ['09:00', '11:00', '14:00', '16:00']);
  }
  for (const day of saturdays) {
    for (const time of [...wishTimes(day), 'Flexibel']) assert.equal(validWish(day, time), true);
    for (const time of ['', '10:00', '12:00', 'flexibel']) assert.equal(validWish(day, time), false);
  }
  assert.equal(validWish('2027-01-09', '14:00'), false);
  assert.equal(validWish('2027-01-09', '16:00'), false);
});

test('No time preference is accepted for unknown dates, even flexible ones', () => {
  for (const date of ['', '2027-01-30', '2027-1-9', '2027-01-09T00:00:00Z']) {
    assert.deepEqual(wishTimes(date), []);
    assert.equal(validWish(date, '09:00'), false);
    assert.equal(validWish(date, 'Flexibel'), false);
  }
});

test('Each Saturday closes at midnight in Zofingen, independent of the visitor time zone', () => {
  const days = ['2027-01-09', '2027-01-16', '2027-01-23'].filter(day => !fullyBooked.includes(day));
  assert.deepEqual(availableDays(new Date('2026-12-27')), days);
  days.forEach((day, i) => {
    const midnight = Date.parse(day + 'T00:00:00+01:00');
    assert.deepEqual(availableDays(new Date(midnight - 1)), days.slice(i));
    assert.deepEqual(availableDays(new Date(midnight)), days.slice(i + 1));
  });
});
