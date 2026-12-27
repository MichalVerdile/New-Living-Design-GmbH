import { availableDays, validWish, wishTimes } from '../../src/pages/bad-samstag/dates.js';

export type Booking = {
  id: string;
  date: string;
  time: string;
  name: string;
  phone: string;
  plz: string;
  source: string;
  via: string;
  status: 'pending' | 'confirmed' | 'cancelled';
  createdAt: string;
  updatedAt: string;
  updatedBy?: string;
  notified: boolean;
};

const sources = ['google', 'facebook', 'instagram', 'tiktok', 'direct'];
const manualSources = ['phone', 'whatsapp', 'facebook', 'instagram', 'tiktok'];
const media = ['cpc', 'organic_social', 'paid_social', 'dm', 'direct'];

export class AgendaError extends Error {
  readonly status: number;
  constructor(status: number) {
    super('Agenda');
    this.status = status;
  }
}
function fail(status: 400 | 409 | 429): never {
  throw new AgendaError(status);
}

function bookingId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value)) fail(400);
  return value.toLowerCase();
}

// Compare Swiss local, +41 (0)... and 0041... spellings without changing the number shown to staff.
function phoneKey(phone: string): string {
  const compact = phone.replace(/[ .()-]/g, '').replace(/^00/, '+');
  return compact.replace(/^(?:\+?41)?0?([1-9]\d{8})$/, '+41$1');
}

export function days(rows: Booking[], now: Date): Record<string, string[]> {
  const free: Record<string, string[]> = {};
  for (const date of availableDays(now)) {
    const times = wishTimes(date).filter(time =>
      !rows.some(row => row.date === date && row.time === time && row.status !== 'cancelled'));
    if (times.length) free[date] = times;
  }
  return free;
}

export function reserve(rows: Booking[], data: Record<string, unknown>, now: Date, manual: boolean): { row: Booking; created: boolean } {
  const id = bookingId(data?.id);
  const { date, time, plz, name, phone } = data;
  const source = manual && data.source === undefined ? 'phone' : data.source;
  const via = manual ? 'manual' : data.via;
  if (typeof date !== 'string' || typeof time !== 'string' || !validWish(date, time) ||
      (manual && time === 'Flexibel') || (data.trap !== undefined && data.trap !== '') ||
      typeof source !== 'string' || !(manual ? manualSources : sources).includes(source) ||
      typeof via !== 'string' || (!manual && !media.includes(via)) ||
      typeof plz !== 'string' || !/^[1-9]\d{3}$/.test(plz) ||
      typeof name !== 'string' || name.length > 90 || !/\p{L}/u.test(name) || /[\p{C}<>]/u.test(name) ||
      typeof phone !== 'string' || phone.length > 28 || !/^\+?[0-9 .()-]+$/.test(phone) ||
      !/^\d{9,15}$/.test(phone.replace(/\D/g, '')) || !/^\+?[1-9]\d{8,14}$/.test(phoneKey(phone))) fail(400);

  const key = phoneKey(phone);
  const previous = rows.find(row => row.id === id);
  if (previous) {
    if (previous.date !== date || previous.time !== time || previous.name !== name.trim() ||
        phoneKey(previous.phone) !== key || previous.plz !== plz || previous.source !== source ||
        previous.via !== via || previous.status === 'cancelled') fail(409);
    return { row: previous, created: false };
  }
  const free = days(rows, now)[date];
  if (!free || (time !== 'Flexibel' && !free.includes(time))) fail(409);
  if (rows.some(row => row.status !== 'cancelled' && phoneKey(row.phone) === key)) fail(429);

  const timestamp = now.toISOString();
  const row: Booking = {
    id, date, time, name: name.trim(), phone: phone.trim(), plz, source, via,
    status: manual ? 'confirmed' : 'pending', createdAt: timestamp, updatedAt: timestamp, notified: false,
  };
  rows.push(row);
  return { row, created: true };
}

export function manage(rows: Booking[], data: Record<string, unknown>, now: Date): Booking {
  const id = bookingId(data?.id);
  const { action, previous, time } = data;
  if (typeof previous !== 'string') fail(400);
  const row = rows.find(r => r.id === id);
  if (!row || row.updatedAt !== previous || row.status === 'cancelled') fail(409);
  if (action === 'notify') {
    if (row.notified) fail(409);
    return row;
  }
  if (action === 'cancel') {
    row.status = 'cancelled';
  } else if (action === 'release') {
    if (row.status !== 'pending' || row.time === 'Flexibel') fail(409);
    row.time = 'Flexibel';
  } else if (action === 'confirm') {
    if (row.status !== 'pending' || !availableDays(now).includes(row.date)) fail(409);
    if (row.time === 'Flexibel') {
      if (typeof time !== 'string' || !wishTimes(row.date).includes(time)) fail(400);
      if (!days(rows, now)[row.date]?.includes(time)) fail(409);
      row.time = time;
    } else if (time !== undefined && time !== row.time) fail(400);
    row.status = 'confirmed';
  } else fail(400);

  // Keep optimistic locking reliable even for two changes within one millisecond.
  row.updatedAt = new Date(Math.max(now.getTime(), Date.parse(row.updatedAt) + 1)).toISOString();
  return row;
}
