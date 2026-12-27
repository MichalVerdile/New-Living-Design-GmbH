export const saturdays = ['2027-01-09', '2027-01-16', '2027-01-23'] as const;
// Ausgebuchte Samstage hier eintragen, z. B. ['2027-01-09'].
export const fullyBooked: readonly (typeof saturdays)[number][] = [];

const swissDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich' }); // YYYY-MM-DD
const label = new Intl.DateTimeFormat('de-CH', { dateStyle: 'long', timeZone: 'Europe/Zurich' });

export function availableDays(now: Date): string[] {
  const today = swissDay.format(now);
  return saturdays.filter(day => day > today && !fullyBooked.includes(day));
}

export function dayLabel(iso: string): string {
  return label.format(new Date(iso));
}

export function wishTimes(date: string): readonly string[] {
  if (!saturdays.some(day => day === date)) return [];
  return date === saturdays[0] ? ['09:00', '11:00'] : ['09:00', '11:00', '14:00', '16:00'];
}

export function validWish(date: string, time: string): boolean {
  const times = wishTimes(date);
  return times.length > 0 && (time === 'Flexibel' || times.includes(time));
}
