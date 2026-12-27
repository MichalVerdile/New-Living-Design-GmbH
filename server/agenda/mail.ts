import { business } from '../../src/config/business.js';
import type { Booking } from './bookings.js';

const recipients = [business.emailSecondary, business.email];
const dateLabel = new Intl.DateTimeFormat('it-CH', { dateStyle: 'full', timeZone: 'Europe/Zurich' });
const channels = new Map([
  ['google', 'Google'], ['instagram', 'Instagram'], ['facebook', 'Facebook'], ['tiktok', 'TikTok'],
  ['direct', 'Diretto'], ['phone', 'Telefono'], ['whatsapp', 'WhatsApp'], ['manual', 'Inserimento manuale'],
  ['cpc', 'Clic a pagamento'], ['paid_social', 'Social a pagamento'],
  ['organic_social', 'Social organico'], ['dm', 'Messaggio privato'],
]);

export function createMail(env: Record<string, string | undefined>, send: typeof fetch = fetch) {
  const failure = 'Invio email non confermato.';

  async function deliver(to: string[], subject: string, text: string, key?: string): Promise<void> {
    const token = env.RESEND_API_KEY?.trim();
    if (!token) throw new Error(failure);
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    if (key) headers['Idempotency-Key'] = key;
    const from = env.BADPLANER_FROM?.trim() || 'Badplaner <badplaner@newlivingdesign.ch>';
    try {
      const response = await send('https://api.resend.com/emails', {
        method: 'POST', headers, body: JSON.stringify({ from, to, subject, text }),
        signal: AbortSignal.timeout(5000), redirect: 'error',
      });
      const id = response.ok && (await response.json())?.id;
      if (typeof id === 'string' && id.trim()) return;
    } catch {
      // Do not expose provider errors, addresses or credentials to the caller.
    }
    throw new Error(failure);
  }

  return {
    async login(email: string, code: string): Promise<void> {
      const recipient = recipients.find(address => address === email);
      if (!recipient || typeof code !== 'string' || !/^\d{8}$/.test(code)) throw new Error(failure);
      await deliver([recipient], 'Codice di accesso all’agenda NLD',
        `Il tuo codice di accesso è ${code}. Scade tra 10 minuti.\n\nNon condividerlo. Se non hai richiesto l’accesso, ignora questa email.`);
    },
    async notify(row: Booking): Promise<void> {
      const time = row.time === 'Flexibel' ? 'orario da concordare' : `ore ${row.time}`;
      const source = channels.get(row.source) ?? 'Diretto';
      const via = row.via === 'direct' ? '' : ` · ${channels.get(row.via) ?? 'Altro'}`;
      const state = { pending: 'Da confermare', confirmed: 'Confermato', cancelled: 'Annullato' }[row.status];
      // Only label the synthetic QA contact. The booking, security and delivery paths stay identical.
      const test = row.name === 'Prova interna NLD' && row.phone === '0700000001';
      const text = [
        ...(test ? ['PROVA INTERNA NLD · Nessun cliente da richiamare.', ''] : []),
        `Bad-Samstag a Zofingen · ${state}`,
        `${dateLabel.format(new Date(row.date))}, ${time}`,
        `Provenienza · ${source}${via}`,
        `Riferimento · ${row.id.slice(0, 8).toUpperCase()}`,
        '', 'Apri l’agenda per i dettagli.', `${business.siteUrl}/agenda/`,
      ].join('\n');
      const subject = test ? 'PROVA NLD · Bad-Samstag · Verifica notifiche' : 'Bad-Samstag · Aggiornamento in agenda';
      await deliver(recipients, subject, text, `agenda/${row.id}/${row.updatedAt}`);
    },
  };
}
