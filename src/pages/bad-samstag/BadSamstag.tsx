import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import SEOHead from '../../components/seo/SEOHead';
import { business } from '../../config/business';
import { photoUrl } from '../../data/references';
import { trackLead } from '../../utils/tracking';
import { availableDays, dayLabel, validWish, wishTimes } from './dates';
import { createBookingClient } from './client';
import { useAvailableDays } from './useAvailableDays';
import styles from './BadSamstag.module.css';

const image = photoUrl('bad-marmor-grau-02.webp');
const address = business.address;

type Agenda = ReturnType<typeof createBookingClient>;

function requestError(status: number) {
  if (status === 429) return 'Zu viele Anfragen. Bitte warten Sie einige Minuten und versuchen Sie es erneut.';
  if (status === 400 || status === 422) return 'Bitte prüfen Sie Ihre Angaben und versuchen Sie es erneut.';
  if (status === 503) return 'Der Dienst ist vorübergehend nicht verfügbar. Bitte versuchen Sie es später erneut.';
  return 'Wir konnten den Eingang nicht bestätigen. Bitte versuchen Sie es mit denselben Angaben erneut.';
}

export default function BadSamstag({ agenda }: { agenda?: Agenda }) {
  const { search } = useLocation();
  const [client] = useState(() => createBookingClient(search));
  const schedule = agenda ?? client;
  const calendar = useAvailableDays();
  const [status, setStatus] = useState<'idle' | 'sending' | 'expired' | 'ok' | number>('idle');
  const [choice, setChoice] = useState({ date: '', time: 'Flexibel' });
  const [requested, setRequested] = useState({ date: '', time: '' });
  const busy = useRef(false);
  const feedback = useRef<HTMLDivElement>(null);
  const latestRead = useRef<symbol | null>(null);
  // null while loading, undefined when offline, {} when fully booked.
  const [slots, setSlots] = useState<Record<string, string[]> | null | undefined>(null);
  const days = calendar?.filter(day => slots?.[day]?.length) ?? [];
  const ended = calendar?.length === 0;
  const closed = status !== 'sending' && (ended || (!!calendar && !!slots && !days.length));
  const selected = days.includes(choice.date) ? choice.date : '';
  const times = (day: string) => slots?.[day] ?? [];
  const afternoonDays = days.filter(day => times(day).some(time => time >= '12:00'));
  const conflict = choice.time === '';

  const refresh = useCallback(async () => {
    if (busy.current || (!agenda && latestRead.current) || !availableDays(new Date()).length) return;
    const id = Symbol();
    latestRead.current = id;
    try {
      const free = await schedule.free();
      if (id !== latestRead.current) return;
      const next: Record<string, string[]> = {};
      for (const day of availableDays(new Date())) {
        const offered = wishTimes(day).filter(time => Array.isArray(free[day]) && free[day].includes(time));
        if (offered.length) next[day] = offered;
      }
      setSlots(next);
      setChoice(previous => {
        if (!previous.date) return previous;
        const options = next[previous.date];
        if (!options) return { date: '', time: '' };
        if (previous.time && previous.time !== 'Flexibel' && !options.includes(previous.time)) {
          return { ...previous, time: '' };
        }
        return previous;
      });
    } catch {
      if (id === latestRead.current) setSlots(undefined);
    } finally {
      if (id === latestRead.current) latestRead.current = null;
    }
  }, [agenda, schedule]);

  // A timed-out POST may have held the last slot. Keep it selected for an identical retry.
  const uncertain = !agenda && typeof status === 'number' && (!status || status >= 500);
  const paused = status === 'ok' || ended || uncertain;
  useEffect(() => {
    if (paused) return;
    const update = () => { if (!document.hidden) void refresh(); };
    update();
    const timer = window.setInterval(update, agenda ? 4000 : 60000);
    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      latestRead.current = null;
      window.clearInterval(timer);
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [agenda, paused, refresh]);

  useEffect(() => {
    if (status === 'ok' || typeof status === 'number') {
      feedback.current?.focus({ preventScroll: true });
      feedback.current?.scrollIntoView({ block: 'center' });
    }
  }, [status]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || !slots || closed || conflict) return;
    const data = new FormData(event.currentTarget);
    if (agenda && data.get('_gotcha')) return;
    const date = String(data.get('wunschtermin'));
    const time = String(data.get('wunschzeit') ?? 'Flexibel');
    if (!availableDays(new Date()).includes(date) || !validWish(date, time)) {
      setChoice({ date: '', time: 'Flexibel' });
      setStatus('expired');
      return;
    }
    if (date !== selected || time !== choice.time || (time !== 'Flexibel' && !times(date).includes(time))) {
      setChoice({ date: selected, time: '' });
      void refresh();
      return;
    }

    data.set('name', String(data.get('name')).trim());
    data.set('wunschzeit', time);
    busy.current = true;
    latestRead.current = null;
    setStatus('sending');
    try {
      await schedule.request(data);
    } catch (error) {
      busy.current = false;
      const code = error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : 0;
      if (code === 409) {
        setChoice({ date, time: '' });
        setSlots(null);
        setStatus('idle');
        void refresh();
        return;
      }
      if (agenda) setSlots(undefined);
      setStatus(code);
      return;
    }
    setRequested({ date, time });
    setStatus('ok');
    if (!agenda && !data.get('_gotcha')) trackLead('form', 'bad-samstag-2027');
  }

  return (
    <main id="main-content" className={styles.page}>
      <SEOHead
        title="Bad-Samstag in Zofingen | New Living Design"
        description="45 Minuten für Ihr Bad. Kostenlose Beratung in der Ausstellung in Zofingen mit einer ersten Kostenschätzung, wenn Ihre Fotos und Masse ausreichen."
        url="/bad-samstag"
        image={business.siteUrl + image}
      />
      <div className={styles.layout}>
        <section className={styles.photo} aria-labelledby="bad-title">
          <figure className={styles.scene}>
            <img src={image} width="1600" height="1102" alt="Heller Aufsatzwaschtisch, schwarze Armatur und beleuchteter ovaler Spiegel vor Platten in grauer Marmoroptik" fetchPriority="high" />
            <figcaption>Realisiert von New Living Design</figcaption>
          </figure>
          <div className={styles.title}>
            <p className={styles.eyebrow}>Bad-Samstag in Zofingen</p>
            <h1 id="bad-title">45 Minuten<br /> für Ihr Bad.</h1>
            <p>{address.street} · {address.zip} {address.city}</p>
          </div>
        </section>

        <section className={styles.panel}>
          {status === 'ok' && (
            <div role="status" ref={feedback} tabIndex={-1} className={styles.result}>
              <p className={styles.eyebrow}>Anfrage eingegangen</p>
              <h2>Vielen Dank!</h2>
              <p>Sie haben einen Termin für den <strong>{dayLabel(requested.date)}{requested.time !== 'Flexibel' && ` um ${requested.time} Uhr`}</strong> angefragt.
                {requested.time === 'Flexibel' && ' Sie sind zeitlich flexibel.'}
                {requested.time !== 'Flexibel'
                  ? ' Wir halten diese Zeit für Sie frei. Wir bestätigen den Termin persönlich am Telefon.'
                  : ' Wir rufen Sie an, um den Termin mit Ihnen zu vereinbaren. Erst dann ist er bestätigt.'}</p>
              <p>Bringen Sie Fotos und die ungefähren Masse Ihres Bads mit. So können wir die Kosten besser einschätzen.</p>
            </div>
          )}
          {closed && status !== 'ok' && (
            <div role="status" className={styles.result}>
              {!ended ? (
                <>
                  <h2>Alle Termine sind belegt.</h2>
                  <p>Zurzeit ist am Bad-Samstag kein Platz mehr frei. Gerne beraten wir Sie an einem anderen Tag in Zofingen.</p>
                </>
              ) : (
                <>
                  <h2>Die Anmeldefrist ist abgelaufen.</h2>
                  <p>Für die Bad-Samstage im Januar nehmen wir keine Anfragen mehr entgegen. Gerne beraten wir Sie an einem anderen Tag in Zofingen.</p>
                </>
              )}
              <Link to="/kontakt">Beratung anfragen</Link>
            </div>
          )}
          {status !== 'ok' && (
            <div hidden={closed}>
              <h2>Ihr Wunschtermin</h2>
              <p className={styles.intro}>Die Beratung in unserer Ausstellung ist <strong>kostenlos und unverbindlich.</strong> Wenn Ihre Fotos und Masse ausreichen, erhalten Sie beim Termin eine schriftliche Kostenschätzung mit Preisspanne.</p>
              {slots === undefined && (
                <div role="alert" className={styles.error}>
                  Die freien Termine konnten nicht geladen werden.{' '}
                  <button type="button" className={styles.retry} onClick={() => { setSlots(null); void refresh(); }}>Erneut laden</button>
                </div>
              )}
              <form onSubmit={submit} method="post" aria-label="Termin für den Bad-Samstag anfragen"
                onChange={() => { if (typeof status === 'number') setStatus('idle'); }}>
                <fieldset className={styles.fields} disabled={!slots || closed || status === 'sending'}>
                  <fieldset className={styles.options}>
                    <legend>Samstag im Januar 2027 wählen</legend>
                    {slots === null && <p role="status">Wir prüfen die freien Termine …</p>}
                    <div className={styles.days}>
                      {days.map(date => (
                        <label key={date} className={styles.date}>
                          <input type="radio" name="wunschtermin" value={date} required
                            aria-label={dayLabel(date)} checked={selected === date}
                            onChange={() => { setChoice({ date, time: 'Flexibel' }); setStatus('idle'); }} />
                          <span>{Number(date.slice(-2))}. Januar</span>
                        </label>
                      ))}
                    </div>
                    {!selected && afternoonDays.length > 0 && (
                      <p className={styles.afternoon}>Am {afternoonDays.map(day => Number(day.slice(-2)) + '.').join(' und ')} Januar auch nachmittags.</p>
                    )}
                  </fieldset>
                  {selected && (
                    <fieldset key={selected} className={styles.options}>
                      <legend>Ihre Wunschzeit <span className={styles.optional}>(optional)</span></legend>
                      <div className={styles.times}>
                        {[...times(selected), 'Flexibel'].map(time => (
                          <label className={styles.time} key={time}>
                            <input type="radio" name="wunschzeit" value={time} checked={choice.time === time}
                              onChange={() => { setChoice({ date: selected, time }); setStatus('idle'); }} />
                            <span>{time}</span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  )}
                  {conflict && slots && (
                    <p role="alert" className={styles.error}>{selected
                      ? 'Diese Uhrzeit ist nicht mehr frei. Bitte wählen Sie eine andere Uhrzeit oder «Flexibel».'
                      : 'Dieser Samstag ist nicht mehr frei. Bitte wählen Sie einen anderen Samstag.'}</p>
                  )}
                  <input type="text" name="_gotcha" tabIndex={-1} autoComplete="off" hidden />
                  <label className={styles.field}>Vor- und Nachname
                    <input type="text" required name="name" autoComplete="name" maxLength={90}
                      pattern=".*\S.*" title="Bitte geben Sie Ihren Namen ein." />
                  </label>
                  <div className={styles.row}>
                    <label className={styles.field}>Telefon
                      <input type="tel" required name="phone" autoComplete="tel" maxLength={28}
                        pattern="(?=(?:\D*\d){9,15}\D*$)\+?[0-9 .\(\)\-]+" title="Bitte geben Sie eine Telefonnummer mit 9 bis 15 Ziffern ein." />
                    </label>
                    <label className={styles.field}>PLZ
                      <input type="text" required name="plz" inputMode="numeric" autoComplete="postal-code"
                        maxLength={4} pattern="[1-9][0-9]{3}" title="Vierstellige Schweizer Postleitzahl" />
                    </label>
                  </div>
                  <p className={styles.help}>{selected && choice.time && choice.time !== 'Flexibel'
                    ? 'Nach Ihrer Anfrage halten wir die gewünschte Zeit für Sie frei. Wir bestätigen den Termin persönlich am Telefon.'
                    : 'Wir rufen Sie persönlich an. Erst mit unserer telefonischen Bestätigung ist Ihr Termin reserviert.'}</p>
                  <button className={styles.submit} type="submit" disabled={!slots || conflict}>
                    {status === 'sending' ? 'Anfrage wird gesendet…' : 'Termin anfragen'}
                    <span aria-hidden="true">→</span>
                  </button>
                </fieldset>
                {typeof status === 'number' && (
                  <div role="alert" ref={feedback} tabIndex={-1} className={styles.error}>{requestError(status)} Sie erreichen uns auch unter <a href={`tel:${business.phone.e164}`}>{business.phone.display}</a>.</div>
                )}
                {status === 'expired' && <p role="alert" className={styles.error}>Bitte wählen Sie einen anderen Samstag.</p>}
                <p className={styles.legal}>Wir verwenden Ihre Angaben zur Bearbeitung Ihrer Anfrage. <Link to="/datenschutz">Datenschutz</Link></p>
              </form>
            </div>
          )}
        </section>
      </div>

      {!closed && (
        <section className={styles.details} aria-label="Vorbereitung und Ablauf">
          <div><h2>Was bringen Sie mit?</h2><p>Ein oder zwei Fotos sowie Länge, Breite und Höhe Ihres Bads genügen als Einstieg. Ein Grundriss hilft uns ebenfalls.</p></div>
          <div><h2>Was passt in Ihr Bad?</h2><p>Wir besprechen die Raumaufteilung und vergleichen Platten, Möbel und Armaturen. Sie erfahren, welche Entscheidungen den Preis beeinflussen.</p></div>
          <div><h2>Wie geht es weiter?</h2><p>Auf Wunsch vereinbaren wir einen Termin bei Ihnen. Die verbindliche Offerte erhalten Sie innert fünf Arbeitstagen nach dem Aufmass vor Ort.</p></div>
        </section>
      )}
    </main>
  );
}

