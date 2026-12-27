const endpoint = '/api/bad-samstag';

async function free(): Promise<Record<string, string[]>> {
  const response = await fetch(endpoint, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw response;
  const { days } = await response.json();
  if (!days || typeof days !== 'object' || Array.isArray(days) ||
      !Object.values(days).every(times => Array.isArray(times) && times.every(t => typeof t === 'string'))) {
    throw new Error('Invalid availability');
  }
  return days;
}

export function createBookingClient(search: string) {
  const params = new URLSearchParams(search);
  function pick(key: string, allowed: string[]) {
    const values = params.getAll(key);
    const value = values[0]?.toLowerCase().trim();
    return values.length === 1 && allowed.includes(value) ? value : 'direct';
  }
  const source = pick('utm_source', ['google', 'facebook', 'instagram', 'tiktok']);
  const via = source === 'direct' ? 'direct' : pick('utm_medium', ['cpc', 'organic_social', 'paid_social', 'dm']);
  // Per form only. Reuse the ID if the confirmation was lost in transit.
  let previous: { key: string; id: string } | undefined;

  async function request(data: FormData) {
    const text = (field: string) => String(data.get(field) ?? '').trim();
    const details = {
      action: 'request', date: text('wunschtermin'), time: text('wunschzeit') || 'Flexibel',
      name: text('name'), phone: text('phone'), plz: text('plz'), source, via, trap: text('_gotcha'),
    };
    const key = JSON.stringify(details);
    if (previous?.key !== key) previous = { key, id: crypto.randomUUID() };
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...details, id: previous.id }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw response;
    if (![200, 201].includes(response.status) || (await response.json()).accepted !== true) {
      throw new Error('Missing confirmation');
    }
  }

  return { free, request };
}
