const $ = id => document.getElementById(id);
const day = new Intl.DateTimeFormat('it-CH', { day: 'numeric', month: 'long', timeZone: 'Europe/Zurich' });
const stamp = new Intl.DateTimeFormat('it-CH', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Zurich' });
const dateLabel = iso => day.format(new Date(iso + 'T12:00:00Z'));
const idleLimit = 15 * 60_000;
let idleTimer, lastUse, running;

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function notice(text, error = false) {
  $('notice').classList.toggle('error', error);
  $('notice').textContent = text;
}

function source(r) {
  const channels = { google: 'Google', instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', phone: 'Telefono', whatsapp: 'WhatsApp', direct: 'Diretto' };
  const via = { dm: 'messaggio', paid_social: 'annuncio', organic_social: 'organico', cpc: 'ricerca a pagamento' };
  return [Object.hasOwn(channels, r.source) ? channels[r.source] : r.source, Object.hasOwn(via, r.via) ? via[r.via] : ''].filter(Boolean).join(' · ');
}

function record(r, free) {
  const card = element('article', '', 'record panel');
  const info = element('div', '');
  const phone = element('a', r.phone);
  phone.href = 'tel:' + r.phone.replace(/(?!^)\+|[^\d+]/g, '').replace(/^(?:0041|\+41)0?/, '+41');
  const flexible = r.time === 'Flexibel';
  const when = dateLabel(r.date) + ' · ' + (flexible ? 'Flessibile' : r.time);
  const status = r.status === 'pending' ? (flexible ? 'Ora da concordare' : 'In attesa di telefonata')
    : r.status === 'confirmed' ? 'Confermato' : 'Annullato';
  info.append(element('p', when + ' · ' + status, 'status ' + r.status),
    element('h3', r.name), phone, document.createTextNode(' · CAP ' + r.plz),
    element('p', source(r) + ' · Rif. ' + r.id.slice(0, 8), 'meta'),
    element('p', 'Ricevuta il ' + stamp.format(new Date(r.createdAt)), 'meta'));
  if (r.updatedBy) info.append(element('p', 'Aggiornato da ' + r.updatedBy + ' · ' + stamp.format(new Date(r.updatedAt)), 'meta'));
  card.append(info);
  if (r.status === 'cancelled') return card;

  const controls = element('div', '', 'actions');
  const times = element('select', '');
  function action(type, label, question, style = '') {
    const btn = element('button', label, style);
    btn.setAttribute('aria-label', label + ' · ' + r.name + ' · ' + when);
    btn.onclick = () => {
      if (running || expired()) return;
      const data = { action: type, id: r.id, previous: r.updatedAt };
      if (type === 'confirm' && flexible) {
        if (!times.reportValidity()) return;
        data.time = times.value;
      }
      if (confirm(question + '\n' + r.name + ' · ' + dateLabel(r.date) + ' · ' + (data.time || (flexible ? 'Flessibile' : r.time)))) run(data);
    };
    controls.append(btn);
  }
  if (r.status === 'pending') {
    if (flexible && free.length) {
      times.setAttribute('aria-label', 'Ora concordata con ' + r.name);
      times.required = true;
      times.append(new Option('Scegli l’ora', ''), ...free.map(t => new Option(t, t)));
      controls.append(times);
    }
    if (!flexible || free.length) action('confirm', 'Conferma', 'Hai concordato questo orario al telefono?', 'primary');
    else controls.append(element('span', 'Nessun orario libero per questo sabato.'));
    if (!flexible) action('release', 'Passa a flessibile', 'Liberare l’ora e conservare la richiesta?');
  }
  if (r.notified === false) {
    info.append(element('p', 'Avviso email non inviato', 'pending'));
    action('notify', 'Ritenta avviso email', 'Riprovare a inviare l’avviso interno?');
  }
  action('cancel', 'Annulla', 'Annullare la richiesta e liberare l’eventuale posto?', 'danger');
  card.append(controls);
  return card;
}

function render({ days, requests, email }) {
  if (!email || !Array.isArray(requests) || !days || typeof days !== 'object' || Array.isArray(days) ||
      !Object.values(days).every(times => Array.isArray(times) && times.every(t => /^\d\d:\d\d$/.test(t)))) {
    throw new Error('Agenda non valida');
  }
  const active = requests.filter(r => r.status !== 'cancelled');
  const pending = active.filter(r => r.status === 'pending');
  const flexible = pending.filter(r => r.time === 'Flexibel').length;
  const free = Object.values(days).flat().length;
  const dates = [...new Set([...Object.keys(days), ...active.map(r => r.date)])].sort();
  $('stats').replaceChildren();
  for (const [value, label] of [[free, 'Posti liberi'], [pending.length - flexible, 'Ore bloccate'],
    [flexible, 'Flessibili'], [active.length - pending.length, 'Confermati']]) {
    const stat = element('div', label);
    stat.prepend(element('b', value));
    $('stats').append(stat);
  }
  const selected = $('slot').value;
  $('slot').replaceChildren(new Option(free ? 'Scegli un orario' : 'Nessun orario libero', ''));
  $('manual').querySelector('button').disabled = !free;
  $('calendar').replaceChildren();
  for (const date of dates) {
    const slots = element('article', '', 'panel');
    slots.append(element('h3', 'Sabato ' + dateLabel(date)));
    const taken = active.filter(r => r.date === date && r.time !== 'Flexibel');
    const times = [...(days[date] || []), ...taken.map(r => r.time)].sort();
    for (const time of times) {
      const request = taken.find(r => r.time === time);
      const line = element('div', '', 'slot');
      const title = request ? (request.status === 'pending' ? 'In attesa' : 'Confermato') + ' · ' + source(request) : 'Libero';
      line.append(element('b', time), element('span', title, request?.status || 'free'));
      slots.append(line);
      if (!request) $('slot').add(new Option(dateLabel(date) + ' · ' + time, date + '/' + time));
    }
    if (!times.length) slots.append(element('p', 'Nessun orario disponibile.'));
    $('calendar').append(slots);
  }
  if ([...$('slot').options].some(o => o.value === selected)) $('slot').value = selected;
  for (const status of ['pending', 'confirmed', 'cancelled']) {
    const rows = requests.filter(r => r.status === status);
    rows.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    $(status).replaceChildren(...rows.map(r => record(r, days[r.date] || [])));
    if (!rows.length) $(status).append(element('p', 'Nessuna voce.', 'empty'));
    if (status === 'cancelled') $('closed-title').textContent = 'Richieste annullate (' + rows.length + ')';
  }
  $('updated').textContent = 'Aggiornata il ' + stamp.format(new Date()) + ' · Ora di Zurigo';
  $('account').textContent = email;
  $('access').reset();
  $('access').hidden = true;
  $('session').hidden = $('desk').hidden = false;
  activity();
}

function codeStep(enabled) {
  $('email').readOnly = $('code').required = enabled;
  $('code').value = '';
  $('code-label').hidden = $('code').disabled = $('restart').hidden = !enabled;
  $('help').textContent = enabled ? 'Se la casella è abilitata, inserisci qui il codice ricevuto. Vale 10 minuti su questo browser. Attendi almeno un minuto prima di richiederne un altro.' : 'Riceverai un codice monouso di 8 cifre all’indirizzo aziendale autorizzato.';
  $('enter').textContent = enabled ? 'Accedi' : 'Richiedi codice';
}

function clearDesk() {
  clearTimeout(idleTimer);
  lastUse = undefined;
  $('session').hidden = $('desk').hidden = true;
  $('access').hidden = false;
  $('access').reset();
  $('manual').reset();
  $('manual-panel').open = false;
  for (const id of ['account', 'slot', 'pending', 'confirmed', 'cancelled', 'calendar', 'stats']) $(id).replaceChildren();
  codeStep(false);
}

async function post(payload, controller) {
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch('/api/bad-samstag', {
      method: 'POST', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store',
      redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: controller.signal,
    });
    if (!res.ok) throw Object.assign(new Error(), { status: res.status });
    if (['list', 'verify'].includes(payload.action)) return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function run(payload) {
  if (running || (payload.action !== 'logout' && expired())) return;
  const { action } = payload;
  const controller = running = new AbortController();
  const write = ['manual', 'confirm', 'release', 'cancel', 'notify'].includes(action);
  $('retry').hidden = true;
  $('app').inert = true;
  $('app').setAttribute('aria-busy', 'true');
  notice('Operazione in corso…');
  let saved = false;
  try {
    let data;
    let conflict = false;
    try {
      data = await post(payload, controller);
    } catch (e) {
      if (!write || e.status !== 409) throw e;
      conflict = true;
    }
    if (running !== controller) return;
    if (action === 'login') {
      codeStep(true);
      notice('');
    } else if (action === 'logout') {
      notice('Accesso terminato.');
    } else {
      if (write) {
        saved = !conflict;
        if (saved && action === 'manual') {
          $('manual').reset();
          $('manual-panel').open = false;
        }
        data = await post({ action: 'list' }, controller);
        if (running !== controller) return;
      }
      render(data);
      notice(conflict ? 'Dati cambiati. Controlla l’agenda aggiornata prima di riprovare.' :
        (write ? 'Operazione registrata. Agenda aggiornata.' : ''), conflict);
    }
  } catch (e) {
    if (running !== controller) return;
    if (e.status === 401) {
      const initial = $('desk').hidden && action === 'list';
      clearDesk();
      notice(initial ? '' : action === 'verify' ? 'Codice non valido o scaduto. Richiedi un nuovo codice.' : 'Sessione scaduta. Accedi di nuovo.', !initial);
    } else if (action === 'logout') {
      notice('Disconnessione non verificata. Chiudi il browser e riprova appena possibile.', true);
    } else if (action === 'manual' && e.status === 429) {
      notice('Verifica se il telefono ha già una richiesta attiva. In caso contrario, attendi prima di riprovare.', true);
    } else if (action === 'list' || saved || (write && e.status !== 400)) {
      $('retry').hidden = false;
      notice(saved ? 'Modifica ricevuta. Ricarica per vedere i dati aggiornati.' :
        write ? 'Esito incerto. Ricarica e verifica i dati prima di riprovare.' : 'Agenda non disponibile. Riprova.', true);
    } else {
      notice(e.status === 429 ? 'Troppi tentativi. Attendi prima di riprovare.' :
        e.status === 400 ? 'Controlla i dati inseriti e riprova.' : 'Operazione non riuscita. Riprova.', true);
    }
  } finally {
    if (running === controller) {
      running = null;
      $('app').inert = !$('retry').hidden;
      $('app').removeAttribute('aria-busy');
      if (!$('access').hidden && !$('code').disabled) $('code').focus();
    }
  }
}

function logout() {
  running?.abort();
  running = null;
  clearDesk();
  run({ action: 'logout' });
}
function expired() {
  if ($('desk').hidden || !lastUse || Date.now() - lastUse < idleLimit) return false;
  logout();
  return true;
}
function activity() {
  if ($('desk').hidden || expired()) return;
  lastUse = Date.now();
  clearTimeout(idleTimer);
  idleTimer = setTimeout(logout, idleLimit);
}
for (const event of ['keydown', 'pointerdown', 'scroll']) document.addEventListener(event, activity, { passive: true });
document.addEventListener('visibilitychange', expired);
window.addEventListener('pagehide', () => {
  running?.abort();
  running = null;
  clearDesk();
});
window.addEventListener('pageshow', event => { if (event.persisted) run({ action: 'list' }); });

$('access').onsubmit = event => {
  event.preventDefault();
  const email = $('email').value.trim();
  run($('code').disabled ? { action: 'login', email } : { action: 'verify', email, code: $('code').value });
  $('code').value = '';
};
$('restart').onclick = () => { codeStep(false); notice(''); $('email').focus(); };
$('logout').onclick = logout;
$('refresh').onclick = $('retry').onclick = () => run({ action: 'list' });
$('manual').onsubmit = event => {
  event.preventDefault();
  if (running || expired() || !$('slot').value || !confirm('Registrare come confermato l’appuntamento telefonico per il ' + $('slot').selectedOptions[0].text + '?')) return;
  const [date, time] = $('slot').value.split('/');
  run({ action: 'manual', id: crypto.randomUUID(), date, time, source: $('source').value, name: $('customer').value.trim(),
    phone: $('phone').value.trim(), plz: $('plz').value.trim() });
};
run({ action: 'list' });
