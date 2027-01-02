'use strict';
const app = document.getElementById('app');
const MODES = { x01: 'X01', cricket: 'Cricket', shanghai: 'Shanghai', clock: 'Around the Clock', fox: 'Fuchsjagd' };
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem('darts-' + key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem('darts-' + key, JSON.stringify(value)); } catch { /* Speicher voll oder gesperrt */ } },
  del(key) { try { localStorage.removeItem('darts-' + key); } catch { /* egal */ } },
};
let user = null, players = [], club = null; // club: Version des Vereinslogos oder null
let leave = () => {}; // räumt die aktuelle Ansicht auf

// ---------- Bausteine ----------

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  return el;
}
const ICONS = {
  check: 'm5 12 5 5 9-10', swap: 'M4 8h15m-4-4 4 4-4 4M20 16H5m4-4-4 4 4 4',
  undo: 'M9 7 4 12l5 5M4 12h10a6 6 0 0 1 0 12', up: 'm5 15 7-7 7 7', down: 'm5 9 7 7 7-7', x: 'M6 6l12 12M18 6 6 18',
  grip: 'M5 9h14M5 15h14', plus: 'M12 5v14M5 12h14', back: 'm15 5-7 7 7 7', people: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM2 21c0-4 3-7 7-7s7 3 7 7M16 3a4 4 0 0 1 0 8M18 14c3 1 4 4 4 7',
  back1: 'M20 6H9l-6 6 6 6h11zM12 10l4 4M16 10l-4 4',
  next: 'm9 5 7 7-7 7', reload: 'M20 11a8 8 0 1 0-2.300 6.300M20 4v7h-7', moon: 'M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500Z', sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 2v2.500M12 19.500V22M2 12h2.500M19.500 12H22M5 5l1.700 1.700M17.300 17.300 19 19M5 19l1.700-1.700M17.300 6.700 19 5', pin: 'M12 21s7-6.500 7-11.500a7 7 0 1 0-14 0C5 14.500 12 21 12 21ZM12 12a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Z', eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  tablet: 'M5 3h14v18H5zM11 18h2', drop: 'M12 3s6.500 7 6.500 11.500a6.500 6.500 0 0 1-13 0C5.500 10 12 3 12 3Z', server: 'M4 4h16v7H4zM4 13h16v7H4zM8 7.500h.01M8 16.500h.01',
  hide: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM4 3l16 18',
  admin: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4', logout: 'M10 4H5v16h5M9 12h11M16 8l4 4-4 4',
};
const icon = name => Board.svg('svg', { viewBox: name === 'undo' ? '0 3 24 24' : '0 0 24 24', class: 'icon', 'aria-hidden': 'true' }, Board.svg('path', { d: ICONS[name] }));
const button = (label, onclick, cls = '', props = {}) => h('button', { type: 'button', class: 'btn ' + cls, onclick, ...props }, label);
const iconButton = (name, label, onclick, props = {}) => h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, onclick, ...props }, icon(name));

let toastTimer;
function toast(message, bad = false) {
  const el = document.getElementById('toast');
  el.textContent = message;
  // Als Popover liegt die Meldung auch über offenen Dialogen
  if (el.showPopover) { if (el.matches(':popover-open')) el.hidePopover(); el.showPopover(); }
  el.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, bad ? 5000 : 2200);
}

class Failure extends Error { constructor(message, status, data = {}) { super(message); this.status = status; this.data = data; } }
async function api(method, path, data) {
  let res;
  try {
    res = await fetch('/api/' + path, { method, headers: method === 'GET' ? {} : { 'X-Darts': '1', 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : data instanceof Blob ? data : JSON.stringify(data || {}) });
  } catch { throw new Failure('Keine Verbindung zum Server.', 0); }
  if (res.ok && res.headers.get('Content-Type') === 'application/octet-stream') return res.blob();
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && user) { user = null; route(); }
    throw new Failure(body.error || 'Der Server antwortet nicht richtig.', res.status, body);
  }
  return body;
}
/** Aktion ausführen, Fehler anzeigen. */
const attempt = fn => async ev => {
  const el = ev && ev.currentTarget;
  if (el && 'disabled' in el) el.disabled = true;
  try { return await fn(ev); } catch (error) {
    if (!(error instanceof Failure)) throw error;
    toast(error.message, true);
  } finally { if (el && 'disabled' in el) el.disabled = false; }
};

function dialog(title, ...body) {
  const el = h('dialog', { 'aria-label': title }, h('header', {}, h('h2', {}, title), iconButton('x', 'Schließen', () => el.close())), ...body);
  el.addEventListener('close', () => el.remove());
  el.addEventListener('click', ev => { if (ev.target === el) el.close(); });
  document.body.append(el);
  el.showModal();
  return el;
}
function confirmDialog(title, text, action, fn, cls = 'danger') {
  const el = dialog(title, h('p', {}, text), h('div', { class: 'actions' },
    button('Abbrechen', () => el.close()), button(action, attempt(async () => { await fn(); el.close(); }), cls)));
}
function field(label, props, hint) {
  const id = 'f' + Math.random().toString(36).slice(2);
  return h('div', { class: 'field' }, h('label', { for: id }, label), props.type === 'password' ? secret(id, props) : h('input', { id, ...props }), hint && h('small', {}, hint));
}
/** Passwortfeld mit Auge. Es ist anfangs verdeckt, form() verdeckt es beim Absenden wieder. */
function secret(id, props) {
  // Ohne Rechtschreibhilfe: Manche Browser schicken den Text dafür sonst ins Internet
  const input = h('input', { id, autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', ...props });
  const eye = iconButton('eye', 'Passwort anzeigen', () => show(input.type === 'password'), { 'aria-controls': id, onpointerdown: ev => ev.preventDefault() }); // die Tastatur bleibt offen
  const show = open => {
    if (open === (input.type === 'text')) return;
    const at = [input.selectionStart, input.selectionEnd], text = open ? 'Passwort verbergen' : 'Passwort anzeigen';
    input.type = open ? 'text' : 'password';
    if (document.activeElement === input) input.setSelectionRange(...at);
    eye.replaceChildren(icon(open ? 'hide' : 'eye'));
    eye.title = text;
    eye.setAttribute('aria-label', text);
  };
  const el = h('div', { class: 'secret' }, input, eye);
  el.addEventListener('hide', () => show(false));
  return el;
}
function form(fields, submit, fn) {
  const error = h('p', { class: 'error', role: 'alert' });
  const send = h('button', { class: 'btn primary wide' }, submit);
  return h('form', { onsubmit: async ev => {
    ev.preventDefault();
    error.textContent = '';
    send.disabled = true;
    for (const el of ev.target.querySelectorAll('.secret')) el.dispatchEvent(new Event('hide'));
    try { await fn(Object.fromEntries(new FormData(ev.target))); } catch (e) {
      if (!(e instanceof Failure)) throw e;
      error.textContent = e.message;
    } finally { send.disabled = false; }
  } }, fields, error, send);
}
/** Felder für Vorname, Nachname und Verein. p: bisherige Angaben, own: die eigenen Daten (der Browser darf sie vorschlagen). */
function personFields(p = {}, own = false) {
  const list = 'l' + Math.random().toString(36).slice(2);
  return [h('div', { class: 'pair' }, field('Vorname', { name: 'name', value: p.first, maxlength: 30, required: true, autocomplete: own ? 'given-name' : 'off' }),
    field('Nachname', { name: 'last', value: p.last, maxlength: 30, autocomplete: own ? 'family-name' : 'off' })),
  field('Spitzname', { name: 'nick', value: p.nick, maxlength: 20, autocomplete: own ? 'nickname' : 'off' }, 'Steht im Spiel und im Turnier statt des ganzen Namens'),
  field('Verein', { name: 'club', value: p.club, maxlength: 40, autocomplete: 'off', list }),
  h('datalist', { id: list }, [...new Set(players.map(x => x.club).filter(Boolean))].sort().map(c => h('option', { value: c }))),
  (club || p.home) && h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'home', checked: p.home }), h('span', {}, 'Eigener Verein', h('small', {}, 'Zeigt automatisch das Vereinslogo dieser Seite')), clubLogo())];
}
/** Auswahl aus wenigen Möglichkeiten. options: [[Wert, Beschriftung], ...] */
function choice(label, options, value, onchange) {
  const name = 'c' + Math.random().toString(36).slice(2);
  return h('fieldset', { class: 'choice' }, h('legend', {}, label), h('div', { class: 'segments' }, options.map(([v, text, off]) =>
    h('label', {}, h('input', { type: 'radio', name, checked: v === value, disabled: !!off, onchange: () => onchange(v) }), h('span', {}, text)))));
}
function select(label, options, value, onchange) {
  const el = h('select', { onchange: () => onchange(el.value) }, options.map(([v, text]) => h('option', { value: v, selected: String(v) === String(value) }, text)));
  return h('label', { class: 'select' }, h('span', {}, label), el);
}
/** Uhrzeit in Viertelstunden als Felder hour und minute. Eine früher minutengenau gespeicherte bleibt wählbar. */
function quarterField(label, value = '') {
  const [hour, minute] = value.split(':'), id = 'f' + Math.random().toString(36).slice(2);
  const pick = (name, list, now, props) => h('select', { name, required: true, ...props }, list.map(v => h('option', { value: v, selected: v === now }, v || 'Std.')));
  const minutes = ['00', '15', '30', '45'];
  return h('div', { class: 'field' }, h('label', { for: id }, label), h('div', { class: 'quarter' },
    pick('hour', [...(hour ? [] : ['']), ...Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'))], hour, { id, 'aria-label': `${label}, Stunde` }), ':',
    pick('minute', minute && !minutes.includes(minute) ? [...minutes, minute].sort() : minutes, minute, { 'aria-label': `${label}, Minute` })));
}

const fullName = id => (players.find(p => p.id === id) || { name: 'Gelöschter Spieler' }).name;
/** Name im Spiel und im Turnier: der Spitzname, sonst der ganze Name. */
const nameOf = id => (players.find(p => p.id === id) || {}).nick || fullName(id);
const nickText = p => p.nick && `„${p.nick}“`;
/** Profilbild und Vereinslogo eines Spielers, soweit vorhanden. Der Name steht immer daneben, deshalb ohne Alternativtext. */
const picture = (p, kind) => p && p[kind] && h('img', { class: kind, onload: kind === 'logo' && showsLogo, src: `/api/players/${p.id}/${kind}?v=${p[kind]}`, alt: '', decoding: 'sync' });
const photoOf = id => picture(players.find(p => p.id === id), 'photo');
/** Vereinslogo eines Spielers: mit dem Haken "Eigener Verein" das der Seite, sonst sein hochgeladenes. */
/** Weiße Logos mit durchsichtigem Hintergrund verschwinden auf Papier und auf heller Seite. Sie bekommen dort eine
    farbige Fläche (Klasse "pale"). Entscheidend ist der Rand zum Durchsichtigen: Ist er überwiegend hell, gilt das Logo als weiß. */
const palePictures = new Map();
function backLogo(img) {
  if (!img.naturalWidth) return;
  if (!palePictures.has(img.src)) {
    const n = 96, k = n / Math.max(img.naturalWidth, img.naturalHeight), w = img.naturalWidth * k, t = img.naturalHeight * k;
    const c = h('canvas', { width: n, height: n }).getContext('2d', { willReadFrequently: true });
    c.drawImage(img, (n - w) / 2, (n - t) / 2, w, t);
    const px = c.getImageData(0, 0, n, n).data, alpha = (x, y) => (x < 0 || y < 0 || x >= n || y >= n ? 0 : px[(y * n + x) * 4 + 3]);
    // Bilder ohne durchsichtige Stellen bringen ihren Hintergrund selbst mit
    const x0 = Math.ceil((n - w) / 2), y0 = Math.ceil((n - t) / 2), x1 = Math.floor(x0 + w) - 1, y1 = Math.floor(y0 + t) - 1;
    let clear = 0, solid = 0, pale = 0, edge = 0, paleEdge = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const a = alpha(x, y), i = (y * n + x) * 4;
      if (a < 40) clear++;
      if (a < 150) continue;
      const bright = (px[i] * .299 + px[i + 1] * .587 + px[i + 2] * .114) > 205, rim = [[2, 0], [-2, 0], [0, 2], [0, -2]].some(([dx, dy]) => alpha(x + dx, y + dy) < 40);
      solid++; if (bright) pale++;
      if (rim) { edge++; if (bright) paleEdge++; }
    }
    palePictures.set(img.src, clear > solid * .05 && pale > solid * .3 && paleEdge > edge * .5);
  }
  img.classList.toggle('pale', palePictures.get(img.src));
}
const showsLogo = ev => backLogo(ev.target);
const homeLogo = p => p && p.home && club && h('img', { class: 'logo', onload: showsLogo, src: '/api/club-logo?v=' + club, alt: '', decoding: 'sync' });
const logoOf = id => { const p = players.find(x => x.id === id); return homeLogo(p) || picture(p, 'logo'); };
const picturesOf = id => [photoOf(id), logoOf(id)];
const clubLogo = () => club && h('img', { class: 'logo club', onload: showsLogo, src: '/api/club-logo?v=' + club, alt: 'Vereinslogo' });
const dateOf = (s, time = true) => new Date(s * 1000).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', ...(time ? { hour: '2-digit', minute: '2-digit' } : {}) });
const timeOf = s => new Date(s * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
/** Spieler oder Team, zu dem "id" in diesem Spiel gehört. g: Spiel vom Server oder gerechnetes Spiel. */
const clubOf = id => { const p = players.find(x => x.id === id); return p && p.club ? h('small', { class: 'verein' }, p.club) : ''; };
const sideName = (g, id) => ((g.config.teams || []).find(t => t.includes(id)) || [id]).map(nameOf).join(' & ');
function outcome(g, winners) {
  const names = [...new Set(winners.map(id => sideName(g, id)))];
  return names.length > 1 ? `Unentschieden: ${names.join(' und ')}` : `${names[0]} ${g.config.teams ? 'gewinnen' : 'gewinnt'}`;
}
const gameKind = g => (g.mode === 'x01' ? String(g.config.start) : g.mode === 'cricket' && g.config.random ? 'Cricket mit Zufallszahlen' : MODES[g.mode]);
/** Hat der angemeldete Benutzer den Haken für diese Funktion? Entscheiden tut immer der Server. */
const can = right => !!user && user.rights.includes(right);
const mayManage = () => ['invite', 'visits', 'watch'].some(can);
const gameTitle = g => gameKind(g) + (g.tournament_name ? `, ${g.tournament_name}` : '') + (g.board_name ? `, ${g.board_name}` : g.board ? `, Scheibe ${g.board}` : '');
const go = hash => { if (location.hash === hash) route(); else location.hash = hash; };

// ---------- Seitenaufbau ----------

const NAV = [['#', 'Spielen'], ['#turniere', 'Turniere'], ['#verlauf', 'Verlauf'], ['#statistik', 'Statistik'], ['#spieler', 'Spieler']];
function page(current, title, ...body) {
  app.className = '';
  app.replaceChildren(
    h('header', { class: 'top' }, brand(),
      h('nav', { 'aria-label': 'Hauptmenü' }, NAV.map(([href, text]) => h('a', { href, 'aria-current': href === current ? 'page' : null }, href === '#' && user.viewer ? 'Live' : text))),
      user.tablet ? h('div', { class: 'account' }, h('span', {}, user.name), iconButton('reload', 'Aktualisieren', attempt(async () => {
        await api('GET', 'state'); // ohne Verbindung lieber eine Meldung als eine leere Seite
        location.reload();
      })), lookButton()) : h('div', { class: 'account' }, user.admin && updateSign(), h('a', { href: '#konto', 'aria-current': current === '#konto' ? 'page' : null }, user.name),
        mayManage() && h('a', { href: '#verwaltung', class: 'icon-btn', title: 'Verwaltung', 'aria-label': 'Verwaltung', 'aria-current': current === '#verwaltung' ? 'page' : null }, icon('admin')),
        iconButton('logout', 'Abmelden', attempt(logout)))),
    h('main', {}, title && h('h1', {}, title), ...body));
}
/** Am Wandtablet: zwischen Hell und Dunkel wechseln, gilt nur für dieses Gerät. Das Symbol zeigt, wohin es geht. */
function lookButton() {
  const dark = document.documentElement.dataset.theme === 'dark';
  const el = iconButton(dark ? 'sun' : 'moon', dark ? 'Helle Darstellung' : 'Dunkle Darstellung', () => { Theme.set(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); el.replaceWith(lookButton()); });
  return el;
}
/** Fragt den Server höchstens stündlich, ob es ein Update gibt. fresh: jetzt fragen, zum Beispiel nach dem Installieren. */
let updateAsked = 0, updateInfo = null, updateKnown = false;
function askUpdate(fresh = false) {
  if (fresh || Date.now() - updateAsked > 3600000) {
    updateAsked = Date.now();
    updateInfo = api('GET', 'admin/update').catch(() => ({}));
    updateInfo.then(u => {
      const first = !updateKnown; // nur beim ersten Erscheinen blinken, nicht bei jedem Seitenwechsel
      updateKnown = u.state === 'new';
      document.querySelectorAll('.top .update').forEach(el => { el.hidden = !updateKnown; if (first) el.classList.add('blink'); });
    });
  }
  return updateInfo;
}
/** Schild neben dem Namen, nur für Admins. Es führt in die Verwaltung, dort steht der Befehl zum Installieren. */
function updateSign() {
  const el = h('a', { href: '#verwaltung', class: 'update', title: 'Update verfügbar', 'aria-label': 'Update verfügbar, zur Verwaltung', hidden: !updateKnown }, 'Update');
  askUpdate();
  return el;
}
const brand = () => h('a', { href: '#', class: 'brand' }, clubLogo(), 'Dartsboard');
async function logout() { await api('POST', 'logout'); user = null; go('#'); route(); }
const loading = () => h('p', { class: 'quiet' }, 'Wird geladen …');

// ---------- Anmeldung und Einladung ----------

const PASSWORD_HINT = 'Mindestens 12 Zeichen, am besten mehrere zufällige Wörter';
function gate(title, ...body) {
  app.className = 'gate';
  const { root } = Board.draw();
  root.setAttribute('aria-hidden', 'true');
  app.replaceChildren(h('div', { class: 'gate-board' }, root), h('main', {}, h('p', { class: 'brand' }, clubLogo(), 'Dartsboard'), h('h1', {}, title), ...body));
}
/** Nach dem Anmelden, wenn das Passwort den heutigen Regeln nicht mehr genügt. Lässt sich verschieben. */
function renewPassword(current) {
  const el = dialog('Bitte neues Passwort setzen', h('p', {}, 'Dein Passwort ist kürzer als 12 Zeichen oder leicht zu erraten. Mit einem neuen ist dein Zugang besser geschützt.'),
    form([h('input', { type: 'text', value: user.username, autocomplete: 'username', hidden: true }),
      field('Neues Passwort', { name: 'password', type: 'password', autocomplete: 'new-password', minlength: 12, required: true }, PASSWORD_HINT)], 'Passwort speichern', async ({ password }) => {
      const p = ownDetails();
      await api('POST', 'account', { name: p.first, last: p.last, club: p.club, nick: p.nick, home: p.home, username: user.username, current, password });
      el.close();
      toast('Neues Passwort gespeichert');
    }), button('Später', () => el.close(), 'wide'));
}
/** Eigene Angaben zum Spieler. Wer nur zuschaut, hat keinen, dann zählt der Name des Zugangs. */
function ownDetails() {
  const words = user.name.split(' '), last = words.length > 1 ? words.pop() : '';
  return players.find(p => p.id === user.player) || { first: words.join(' '), last };
}
const stayBox = () => h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'stay' }), h('span', {}, 'Angemeldet bleiben', h('small', {}, 'Nur auf deinem eigenen Gerät. Ohne Haken endet die Anmeldung nach 4 Stunden ohne Nutzung.')));
function viewLogin() {
  gate('Anmelden', form([
    field('Benutzername', { name: 'username', autocomplete: 'username', autocapitalize: 'none', required: true }),
    field('Passwort', { name: 'password', type: 'password', autocomplete: 'current-password', required: true }), stayBox(),
  ], 'Anmelden', async d => {
    const { renew } = await api('POST', 'login', d);
    await start();
    if (renew && user) renewPassword(d.password);
  }),
  h('p', { class: 'quiet' }, 'Noch keinen Zugang? Dafür brauchst du einen Einladungslink oder den ausgehängten QR-Code.'));
}
async function viewInvite(token) {
  gate('Einladung', loading());
  let info;
  try { info = await api('POST', 'invite/check', { token }); } catch (e) {
    gate('Dieser Link geht nicht mehr', h('p', {}, e.message), button('Zur Anmeldung', () => go('#')));
    return;
  }
  const password = field('Passwort', { name: 'password', type: 'password', autocomplete: 'new-password', minlength: 12, required: true }, PASSWORD_HINT);
  const done = async d => { await api('POST', 'invite/accept', { ...d, token }); history.replaceState(null, '', '#'); await start(); };
  if (info.reset) {
    gate('Neues Passwort', h('p', {}, `Für den Benutzernamen ${info.username}.`), form([password, stayBox()], 'Passwort speichern', done));
    return;
  }
  const fields = personFields({ first: info.name === 'Admin' ? '' : info.name, last: info.last, club: info.club, nick: info.nick, home: info.home }, true);
  gate('Willkommen', h('p', {}, info.viewer ? 'Lege deinen Zugang an. Damit siehst du bei Spielen und Turnieren zu.' : 'Lege deinen Zugang an. Unter deinem Namen erscheinst du in den Spielen.'), form([
    info.viewer ? fields[0] : fields,
    field('Benutzername', { name: 'username', minlength: 3, maxlength: 40, autocomplete: 'username', autocapitalize: 'none', required: true }, 'Zum Anmelden, ohne Leerzeichen'),
    password, stayBox(),
  ], 'Zugang anlegen', done));
}

/** Formular hinter dem ausgehängten QR-Code. */
async function viewRequest(token) {
  gate('Zugang anfragen', loading());
  try { await api('POST', 'request/check', { token }); } catch (e) {
    gate('Zugang anfragen', h('p', {}, e.message), button('Zur Anmeldung', () => go('#')));
    return;
  }
  gate('Zugang anfragen', h('p', {}, 'Deine Anfrage wird geprüft. Sobald sie freigegeben ist, meldest du dich mit diesen Angaben an.'), form([
    personFields({}, true),
    field('Benutzername', { name: 'username', minlength: 3, maxlength: 40, autocomplete: 'username', autocapitalize: 'none', required: true }, 'Zum Anmelden, ohne Leerzeichen'),
    field('Passwort', { name: 'password', type: 'password', autocomplete: 'new-password', minlength: 12, required: true }, PASSWORD_HINT),
  ], 'Anfrage senden', async d => {
    await api('POST', 'request', { ...d, token });
    gate('Anfrage gesendet', h('p', {}, 'Nach der Freigabe kannst du dich mit deinem Benutzernamen und Passwort anmelden.'), button('Zur Anmeldung', () => go('#'), 'primary'));
  }));
}

// ---------- Einladung an einen anderen Verein ----------

const whenText = v => new Date(`${v.day}T${v.clock}`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) + `, ${v.clock} Uhr`;
/** Links für Navi-Apps. Google Maps geht überall, notfalls im Browser. Erst beim Antippen erfährt der Dienst etwas. */
const routes = venue => {
  const to = encodeURIComponent(`${venue.street}, ${venue.city}`);
  return { google: 'https://www.google.com/maps/dir/?api=1&destination=' + to, apple: 'https://maps.apple.com/?daddr=' + to, other: 'geo:0,0?q=' + to };
};
/** Die Seite hinter dem Link: Termin, Adresse und Route, ohne Anmeldung. */
async function viewVisit(token) {
  gate('Einladung', loading());
  let visit, venue;
  try { ({ visit, venue } = await api('POST', 'visit', { token })); } catch (e) {
    gate('Einladung', h('p', {}, e.message));
    return;
  }
  const to = routes(venue), link = (label, href, cls = '') => h('a', { class: 'btn wide ' + cls, href, target: href.startsWith('https') ? '_blank' : null, rel: 'noopener noreferrer' }, label);
  gate(visit.occasion, h('p', {}, h('strong', {}, venue.host), ' lädt ', h('strong', {}, visit.club), ' herzlich ein.'),
    h('dl', { class: 'visit' }, h('dt', {}, 'Wann'), h('dd', {}, whenText(visit)), h('dt', {}, 'Wo'), h('dd', {}, venue.street, h('br'), venue.city),
      venue.hint && [h('dt', {}, 'Anfahrt'), h('dd', {}, venue.hint)], visit.note && [h('dt', {}, 'Nachricht'), h('dd', {}, visit.note)]),
    link('Route mit Google Maps', to.google, 'primary'),
    /iPhone|iPad|Macintosh/.test(navigator.userAgent) && link('Route mit Apple Karten', to.apple),
    /Android/.test(navigator.userAgent) && link('Andere Navi-App', to.other));
}
/** Einladung auf Papier oder als PDF, der QR-Code öffnet die Route direkt. */
const printVisit = (visit, venue) => printSheet(h('div', { class: 'poster visit-sheet' }, clubLogo(), h('h1', {}, 'Einladung'),
  h('p', {}, h('strong', {}, venue.host), ' lädt ', h('strong', {}, visit.club), ' herzlich ein.'),
  h('div', {}, h('h2', {}, visit.occasion), h('p', {}, whenText(visit))), h('div', {}, h('p', {}, venue.street, h('br'), venue.city), venue.hint && h('p', { class: 'note' }, venue.hint)), visit.note && h('p', { class: 'note' }, visit.note),
  h('div', {}, qrSvg(routes(venue).google), h('p', { class: 'note' }, 'Code scannen und Route in Google Maps öffnen'))), `Einladung ${visit.club} ${visit.day}`);
function venueDialog(venue, load) {
  const v = venue || {};
  const el = dialog('Adresse des Vereinsheims', form([
    field('Euer Verein', { name: 'host', value: v.host, maxlength: 60, required: true, autocomplete: 'off' }, 'So steht er in der Einladung'),
    field('Straße und Hausnummer', { name: 'street', value: v.street, maxlength: 80, required: true, autocomplete: 'off' }),
    field('PLZ und Ort', { name: 'city', value: v.city, maxlength: 60, required: true, autocomplete: 'off' }),
    field('Hinweis zur Anfahrt', { name: 'hint', value: v.hint, maxlength: 200, autocomplete: 'off', placeholder: 'Parkplatz hinter der Halle' }, 'Freiwillig'),
  ], 'Speichern', async d => {
    const saved = await api('PUT', 'admin/venue', d);
    el.close();
    await load();
    toast('Adresse gespeichert');
    if (!venue) checkRoute(saved.venue);
  }));
}
/** Eine falsch geschriebene Adresse fiele sonst erst dem Gast auf. */
const checkRoute = venue => dialog('Stimmt die Route?', h('p', {}, 'Öffne sie einmal und prüfe, ob das Ziel richtig ist. Dabei geht die Adresse an Google.'),
  h('a', { class: 'btn primary wide', href: routes(venue).google, target: '_blank', rel: 'noopener noreferrer' }, 'Route testen'));
function visitDialog(visit, load) {
  const v = visit || { occasion: 'Freundschaftsspiel' }, list = 'l' + Math.random().toString(36).slice(2);
  const el = dialog(visit ? 'Einladung ändern' : 'Verein einladen', form([
    field('Verein', { name: 'club', value: v.club, maxlength: 60, required: true, autocomplete: 'off', list }), h('datalist', { id: list }, [...new Set(players.map(p => p.club).filter(Boolean))].sort().map(c => h('option', { value: c }))),
    field('Anlass', { name: 'occasion', value: v.occasion, maxlength: 60, required: true, autocomplete: 'off' }),
    h('div', { class: 'pair' }, field('Datum', { name: 'day', type: 'date', value: v.day, min: new Date().toLocaleDateString('sv-SE'), required: true }), quarterField('Uhrzeit', v.clock)),
    field('Nachricht', { name: 'note', value: v.note, maxlength: 300, autocomplete: 'off' }, 'Freiwillig'),
  ], visit ? 'Speichern' : 'Einladung erstellen', async ({ hour, minute, ...d }) => {
    d.clock = `${hour}:${minute}`;
    const { id } = await api(visit ? 'PUT' : 'POST', 'admin/visits' + (visit ? '/' + visit.id : ''), d);
    el.close();
    const data = await load(), made = data && data.visits.find(x => x.id === id);
    if (visit) toast('Geändert, der Link bleibt derselbe'); else if (made) showVisit(made);
  }));
}
const showVisit = v => showLink(v, `Einladung für ${v.club}`, 'Schicke den Link an den Verein. Er zeigt ohne Anmeldung Termin, Adresse und Route und gilt bis zum Tag des Termins.');
function visitSection(data, load) {
  const { venue, visits } = data;
  return h('section', {},
    h('p', { class: 'quiet' }, venue ? 'Der Verein bekommt einen Link mit Termin, Adresse und Route für die Navi-App. Einen Zugang zum Dartsboard bekommt er damit nicht.'
      : user.admin ? 'Trage zuerst die Adresse eures Vereinsheims ein. Sie steht nur in den Einladungen, nicht auf der Anmeldeseite.' : 'Dafür muss ein Admin zuerst die Adresse des Vereinsheims eintragen.'),
    venue && h('p', {}, h('strong', {}, venue.host), `, ${venue.street}, ${venue.city}`),
    visits.length > 0 && h('ul', { class: 'people' }, visits.map(v => h('li', {}, h('span', {}, v.club, h('small', {}, v.occasion), h('small', {}, whenText(v))),
      button('Link', () => showVisit(v), 'small'), venue && button('Drucken', () => printVisit(v, venue), 'small'),
      v.mine && button('Ändern', () => visitDialog(v, load), 'small'),
      v.mine && button('Löschen', () => confirmDialog(`Einladung für ${v.club} löschen?`, 'Der Link geht dann nicht mehr. Der Verein erfährt davon nichts, sag am besten selbst Bescheid.', 'Löschen', async () => { await api('DELETE', 'admin/visits/' + v.id); await load(); }), 'small')))),
    h('div', { class: 'actions left' }, venue && button('Verein einladen', () => visitDialog(null, load), 'primary'),
      user.admin && button(venue ? 'Adresse ändern' : 'Adresse eintragen', () => venueDialog(venue, load), venue ? '' : 'primary'),
      venue && user.admin && button('Route testen', () => checkRoute(venue))));
}

// ---------- Startseite ----------

async function viewHome() {
  const running = h('section'), waiting = h('div'), cups = h('section');
  const card = (preset, big, small) => h('a', { class: 'mode', href: '#neu/' + preset }, h('strong', {}, big), small && h('span', {}, small));
  page('#', '', installHint(), waiting, cups, running,
    !can('games') && h('p', { class: 'quiet' }, 'Eigene Spiele anlegen darfst du nicht. Laufende Spiele und Turniere kannst du öffnen und dabei zusehen.'),
    can('games') && h('section', {}, h('h2', {}, 'Neues Spiel'),
      h('div', { class: 'starts' }, [301, 501, 701, 1001].map(n => card('x01-' + n, String(n)))),
      h('div', { class: 'modes' }, card('cricket', 'Cricket', '15 bis 20 und Bull'), card('zufall', 'Zufalls-Cricket', 'Sechs ausgeloste Zahlen und Bull'))),
    can('tournaments') && h('section', {}, h('h2', {}, 'Turnier'), h('div', { class: 'modes' }, h('a', { class: 'mode', href: '#turnier-neu' }, h('strong', {}, 'Neues Turnier'), h('span', {}, 'K.-o. oder jeder gegen jeden')))),
    can('games') && h('section', {}, h('h2', {}, 'Training'), h('div', { class: 'modes three' },
      card('shanghai', 'Shanghai', 'Jede Runde eine andere Zahl'), card('clock', 'Around the Clock', 'Von 1 bis 20 der Reihe nach'),
      card('fox', 'Fuchsjagd', 'Die Jäger holen den Fuchs ein'))));
  await fillHome(waiting, cups, running);
}
/** Laufende Spiele, Turniere und wartende Anfragen auf der Startseite. */
async function fillHome(waiting, cups, running, quiet = false) {
  try {
    const [{ open }, state] = await Promise.all([api('GET', 'games'), api('GET', 'state')]);
    if (state.user) ({ user, players } = state);
    running.replaceChildren();
    if (state.requests) waiting.append(h('a', { class: 'btn primary wide', href: '#verwaltung' }, state.requests === 1 ? 'Eine Zugangsanfrage wartet' : `${state.requests} Zugangsanfragen warten`));
    api('GET', 'tournaments').then(({ tournaments }) => {
      const list = tournaments.map(t => [t, Tournament.plan(t)]).filter(([, p]) => !p.done);
      cups.replaceChildren();
      if (list.length) cups.append(h('h2', {}, list.length === 1 ? 'Laufendes Turnier' : 'Laufende Turniere'), h('div', { class: 'running' }, list.map(tournamentCard)));
    }).catch(() => {});
    if (!open.length) return;
    running.append(h('h2', {}, open.length === 1 ? 'Läuft gerade' : 'Laufende Spiele'), h('div', { class: 'running' }, open.map(g => {
      const game = Stats.load(g);
      return h('a', { href: '#spiel/' + g.id }, h('strong', {}, gameTitle(g)),
        h('span', {}, game.sides().map(p => `${sideName(g, p.id)} ${{ x01: p.left, cricket: p.points, shanghai: p.points }[g.mode] ?? game.summary(p)}`).join(', ')),
        h('em', {}, !g.writes ? 'Zuschauen' : g.mine || user.tablet ? 'Weiterspielen' : 'Du darfst eintragen'));
    })));
  } catch (e) { if (user && !quiet) toast(e.message, true); }
}

// ---------- Wandtablet: eigene Startseite und Pausenbild ----------

const RECENT = 12;
const remember = ids => { if (user.tablet) store.set('recent', [...ids, ...store.get('recent', []).filter(id => !ids.includes(id))].slice(0, 40)); };
/** Spiel und Spieler antippen, los geht's. Die Reihenfolge des Antippens ist die Wurffolge. */
function viewTablet() {
  let kind = store.get('tablet-game', '501'), ids = [], all = false;
  const running = h('section'), cups = h('section'), crew = h('div', { class: 'crew' }), rule = h('p', { class: 'quiet' });
  const start = button('Spiel starten', attempt(async () => {
    const x01 = kind !== 'cricket';
    await startGame({ mode: x01 ? 'x01' : 'cricket', config: x01 ? { start: +kind, in: 'single', out: 'double', players: ids } : { numbers: Darts.CRICKET, random: false, players: ids } }, id => { remember(ids); go('#spiel/' + id); });
  }), 'primary wide');
  const games = h('div', { class: 'starts three' });
  function draw() {
    games.replaceChildren(...[['301', '301'], ['501', '501'], ['cricket', 'Cricket']].map(([key, text]) => h('button', { type: 'button', class: 'mode', 'aria-pressed': String(kind === key), onclick: () => { kind = key; store.set('tablet-game', key); draw(); } }, h('strong', {}, text))));
    rule.textContent = kind === 'cricket' ? '15 bis 20 und Bull, jede Zahl dreimal treffen.' : 'Beliebig anfangen, mit einem Doppel ausmachen.';
    ids = ids.filter(id => players.some(p => p.id === id));
    const recent = store.get('recent', []), rank = p => (recent.indexOf(p.id) + 1 || 1e6);
    const list = [...players].sort((a, b) => rank(a) - rank(b)), shown = list.filter((p, i) => all || i < RECENT || ids.includes(p.id));
    crew.replaceChildren(...shown.map(p => h('button', { type: 'button', class: 'face', 'aria-pressed': String(ids.includes(p.id)), onclick: () => { ids = ids.includes(p.id) ? ids.filter(id => id !== p.id) : [...ids, p.id]; draw(); } },
      photoOf(p.id), h('span', {}, nameOf(p.id)), ids.includes(p.id) && h('b', {}, String(ids.indexOf(p.id) + 1)))),
    ...[!all && list.length > shown.length && button('Alle Spieler zeigen', () => { all = true; draw(); }), button('Gast anlegen', guest)].filter(Boolean));
    start.disabled = !ids.length;
    start.textContent = ids.length ? 'Spiel starten' : 'Erst Spieler antippen';
  }
  function guest() {
    const el = dialog('Gast anlegen', form([field('Vorname', { name: 'name', maxlength: 30, required: true, autocomplete: 'off' }), field('Nachname', { name: 'last', maxlength: 30, autocomplete: 'off' })], 'Anlegen', async d => {
      const res = await api('POST', 'players', d);
      ({ players } = res);
      ids = [...ids, res.id];
      remember([res.id]);
      el.close();
      draw();
    }));
  }
  draw();
  const full = document.fullscreenEnabled && !installed && button('Vollbild', () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}));
  page('#', '', installHint(), cups, running, h('section', {}, h('h2', {}, 'Neues Spiel'), games, rule),
    h('section', {}, h('h2', {}, 'Wer spielt?'), crew),
    h('div', { class: 'actions left' }, button('Andere Spiele und Regeln', () => { if (ids.length) store.set('lineup', ids); go('#auswahl'); }), full), h('div', { class: 'sticky' }, start));
  const load = async quiet => { const before = JSON.stringify(players); await fillHome(h('div'), cups, running, quiet); if (user && JSON.stringify(players) !== before) draw(); };
  load(false);
  const timer = setInterval(() => { if (document.visibilityState === 'visible') load(true); }, 15000);
  leave = () => clearInterval(timer);
}

// Alles jede Minute ein Stück verschieben, damit sich in der Pause nichts einbrennt
const SHIFTS = ['0 0', '.7rem .5rem', '0 1rem', '-.7rem .5rem'];
function showClock(el) {
  const now = new Date();
  if (el) el.replaceChildren(h('strong', {}, now.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })), h('span', {}, now.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })));
  return SHIFTS[now.getMinutes() % SHIFTS.length];
}
/** Pausenbild: Logo, Uhr und letzte Ergebnisse, am Wandtablet darüber sein Name, also die Scheibe. */
function pausePicture(recent, name = '') {
  return h('div', { class: 'pause' }, name && h('p', { class: 'pause-name' }, name), h('div', { class: 'pause-head' }, clubLogo(), h('div', { class: 'clock' })),
    recent.length > 0 && h('section', {}, h('h2', {}, 'Letzte Ergebnisse'), h('ul', { class: 'results' }, recent.map(g => {
      const { winners = [], rows = [] } = g.result, best = rows.find(r => winners.includes(r.p)) || rows[0];
      return h('li', {}, h('span', {}, h('strong', {}, rows.length > 1 && winners.length ? outcome(g, winners) : rows.map(r => nameOf(r.p)).join(', ')), h('small', {}, [gameTitle(g), best && best.v].filter(Boolean).join(', '))), h('time', {}, dateOf(g.updated)));
    }))));
}

const REST = 5 * 60000, REST_PLAYING = 30 * 60000; // mitten im Spiel erst nach einer halben Stunde
let touched = Date.now(), rest = null, restLoaded = 0, program = '', tabletLock = null;
let cupLoaded = 0, cupNow = null, cupKey = '', seenGame = 0; // Turnier am Wandtablet, zuletzt gezeigter Stand und zuletzt geöffnetes Spiel
const playing = () => location.hash.startsWith('#spiel/') && !app.querySelector('.finish');
async function loadRest() {
  restLoaded = Date.now();
  try {
    const [{ done }, state] = await Promise.all([api('GET', 'games'), api('GET', 'state')]);
    if (!rest || !state.user) return;
    if (program && state.app !== program && !playing()) { location.reload(); return; } // neue Fassung auf dem Server
    ({ user, players } = state); // ein Admin kann das Tablet umbenannt haben
    rest.replaceChildren(pausePicture(done.filter(g => g.status === 'done').slice(0, 5), user.name));
    showClock(rest.querySelector('.clock'));
  } catch { /* beim nächsten Mal wieder */ }
}
/** Pause beenden. Uhr und Logo führen immer zur Startseite, alles andere zurück ins Spiel oder Turnier. */
function endRest(ev) {
  if (!rest) return;
  const home = !!(ev && ev.target.closest('.pause-head > *'));
  rest.remove();
  rest = null;
  touched = Date.now();
  if (user && home) go('#'); else if (user && !playing()) go(cupNow ? cupHref(cupNow) : '#');
}
/** Öffnet ein Spiel, das jemand hierher geschickt hat. Läuft ein Turnier mit seiner Scheibe, springt das Wandtablet dorthin: nie mitten aus einem Spiel und nur, wenn gerade niemand tippt. */
async function tabletCup() {
  if (document.visibilityState !== 'visible' || Date.now() - cupLoaded < 5000) return;
  cupLoaded = Date.now();
  let data;
  try { data = await api('GET', 'tablet/cups' + (playing() && !rest ? '?spiel=' + location.hash.slice(7) : '')); } catch { return; }
  if (!user || !user.tablet) return;
  user.name = data.name;
  if (data.open && (rest || !playing() && !document.querySelector('dialog') && Date.now() - touched > 5000)) {
    if (rest) rest.remove();
    rest = null;
    touched = Date.now();
    go('#spiel/' + data.open);
    return;
  }
  const [t, p] = data.tournaments.map(c => [c, Tournament.plan(c)]).find(([, x]) => !x.done) || [];
  cupNow = t ? t.id : null;
  if (!t) return;
  const nr = ownBoard(t), m = matchAt(p, nr), key = [t.id, nr, m && [m.key, m.open, ...m.legs]].join(), hash = '#scheibe/' + t.id;
  if (rest) { // aufwecken nur, wenn es an der Scheibe etwas Neues gibt
    if (!m || key === cupKey || location.hash === '#spiel/' + m.open) return;
    rest.remove();
    rest = null;
    touched = Date.now();
  } else {
    if (playing()) return;
    if (location.hash === hash) { cupKey = key; return; }
    const started = m && m.open && m.open !== seenGame;
    if (document.querySelector('dialog') || Date.now() - touched < (started ? 10000 : 60000)) return;
  }
  cupKey = key;
  go(hash);
}
function tabletTick() {
  if (!user || !user.tablet) { endRest(); return; }
  tabletCup();
  if (!rest && Date.now() - touched > (playing() || cupNow && location.hash === '#scheibe/' + cupNow ? REST_PLAYING : REST)) {
    document.querySelectorAll('dialog').forEach(d => d.close());
    rest = h('button', { type: 'button', class: 'rest', 'aria-label': 'Weiter', onclick: endRest }, pausePicture([], user.name));
    document.body.append(rest);
    loadRest();
  }
  if (!rest) return;
  rest.firstElementChild.style.translate = showClock(rest.querySelector('.clock'));
  if (Date.now() - restLoaded > 60000) loadRest();
}
async function tabletAwake() {
  if (!user || !user.tablet || document.visibilityState !== 'visible' || tabletLock && !tabletLock.released) return;
  try { tabletLock = await navigator.wakeLock.request('screen'); } catch { /* nicht überall möglich */ }
}
for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, () => { touched = Date.now(); }, true);
document.addEventListener('visibilitychange', tabletAwake);
setInterval(tabletTick, 2000);

/** Der Link aus der Verwaltung macht aus diesem Gerät ein Wandtablet. */
function viewConnect(token) {
  gate('Wandtablet', h('p', {}, 'Dieses Gerät bleibt danach dauerhaft verbunden, und jeder kann daran spielen. Eine bisherige Anmeldung auf diesem Gerät endet. Bitte nicht auf deinem eigenen Handy.'),
    button('Dieses Gerät verbinden', attempt(async () => { await api('POST', 'tablet/connect', { token }); history.replaceState(null, '', '#'); await start(); }), 'primary wide'));
}

// ---------- Aufstellung: Spieler hinzufügen, rausnehmen, verschieben ----------

/** get(): Liste der Nummern. on: {add(id), remove(id), order(ids)}. mark(id): Zusatz hinter dem Namen. */
function lineup(get, on, mark = () => '') {
  const list = h('ol', { class: 'lineup' }), pool = h('div', { class: 'pool' });
  const move = (id, to) => {
    const ids = get().filter(x => x !== id);
    ids.splice(Math.max(0, Math.min(ids.length, to)), 0, id);
    on.order(ids);
    render();
  };
  function drag(ev, id, row) {
    if (ev.button) return;
    ev.preventDefault();
    const grip = ev.currentTarget;
    grip.setPointerCapture(ev.pointerId);
    row.classList.add('dragging');
    const onMove = e => {
      const other = [...list.children].find(r => { const b = r.getBoundingClientRect(); return r !== row && e.clientY > b.top && e.clientY < b.bottom; });
      if (!other) return;
      const b = other.getBoundingClientRect(), down = row.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING;
      if (down ? e.clientY > b.top + b.height / 2 : e.clientY < b.top + b.height / 2) {
        other[down ? 'after' : 'before'](row);
        if (!grip.hasPointerCapture(ev.pointerId)) grip.setPointerCapture(ev.pointerId);
      }
    };
    const end = () => {
      grip.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      on.order([...list.children].map(r => +r.dataset.id));
      render();
    };
    grip.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }
  function render(focus) {
    const ids = get();
    list.replaceChildren(...ids.map((id, i) => {
      const name = fullName(id), p = players.find(x => x.id === id) || {}, about = [nickText(p), p.club].filter(Boolean).join(', ');
      const row = h('li', { 'data-id': id },
        h('span', { class: 'grip', title: 'Ziehen zum Verschieben', onpointerdown: ev => drag(ev, id, row) }, icon('grip')),
        picturesOf(id), h('span', { class: 'who' }, name, about && h('small', {}, about), mark(id) && h('small', {}, mark(id))),
        iconButton('up', `${name} nach oben`, () => { move(id, i - 1); render(id + 'up'); }, { disabled: i === 0, 'data-f': id + 'up' }),
        iconButton('down', `${name} nach unten`, () => { move(id, i + 1); render(id + 'down'); }, { disabled: i === ids.length - 1, 'data-f': id + 'down' }),
        iconButton('x', `${name} rausnehmen`, () => { on.remove(id); render(); }));
      return row;
    }));
    if (!ids.length) list.append(h('li', { class: 'empty' }, 'Noch niemand dabei. Tippe unten auf einen Namen.'));
    const rest = players.filter(p => !ids.includes(p.id));
    pool.replaceChildren(...rest.map(p => h('button', { type: 'button', class: 'chip', onclick: () => { on.add(p.id); render(); } }, icon('plus'), p.name)));
    if (focus) { const el = list.querySelector(`[data-f="${focus}"]`); if (el) el.focus(); }
  }
  render();
  const name = h('input', { 'aria-label': 'Vorname des neuen Spielers', placeholder: 'Vorname', maxlength: 30, required: true, autocomplete: 'off' });
  const last = h('input', { 'aria-label': 'Nachname des neuen Spielers', placeholder: 'Nachname', maxlength: 30, autocomplete: 'off', enterkeyhint: 'done' });
  const create = h('form', { class: 'inline', onsubmit: attempt(async ev => {
    ev.preventDefault();
    const res = await api('POST', 'players', { name: name.value, last: last.value });
    players = res.players;
    name.value = last.value = '';
    on.add(res.id);
    render();
  }) }, name, last, h('button', { class: 'btn' }, 'Anlegen'));
  return { el: h('div', {}, list, pool, can('players') && create), render };
}

// ---------- Neues Spiel ----------

/** Spiel anlegen. Wirft jemand davon gerade woanders, wird vorher gefragt. */
async function startGame(body, then) {
  const create = async ask => { const { id } = await api('POST', 'games', { ...body, ...(ask ? { ask } : {}) }); await then(id); };
  try { await create(true); } catch (e) {
    if (!e.data || !e.data.busy) throw e;
    confirmDialog('Trotzdem starten?', e.message, 'Trotzdem starten', () => create(false), 'primary');
  }
}
/** Spieler nachladen, die ein anderes Gerät inzwischen angelegt hat. */
async function meet(ids) {
  if (ids.every(id => players.some(p => p.id === id))) return;
  const state = await api('GET', 'state');
  if (state.user) ({ user, players } = state);
}
const crewOf = g => [...g.config.players, ...g.events.filter(e => e.t === 'add').map(e => e.p)];

// Wer außer dem Ersteller Würfe eintragen darf
const WRITERS_HINT = { own: 'Alle anderen sehen nur zu. Admins und das Wandtablet, an dem gespielt wird, dürfen immer eintragen.',
  some: 'Sie dürfen Würfe eintragen und zurücknehmen, aber nichts abbrechen oder löschen. Mitspielen müssen sie nicht.',
  players: 'Jeder mit eigenem Zugang darf in den Spielen eintragen, in denen er selbst mitspielt.' };
/** Auswahl „Wer darf eintragen?“. Erscheint nur, wenn es außer den Admins noch jemanden mit Zugang gibt. */
function writersPicker(value = [], owner = '', changed = () => {}) {
  const el = h('div', { class: 'links' }), more = h('div', { class: 'links' }), picked = new Set(Array.isArray(value) ? value : []);
  let people = [], kind = value === 'players' ? 'players' : picked.size ? 'some' : 'own';
  const get = () => (kind === 'players' ? 'players' : kind === 'some' ? people.filter(p => picked.has(p.id)).map(p => p.id) : []);
  const detail = () => more.replaceChildren(...(kind === 'some' ? people.map(p => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: picked.has(p.id),
    onchange: ev => { picked[ev.target.checked ? 'add' : 'delete'](p.id); changed(get()); } }), h('span', {}, p.name))) : []), h('p', { class: 'quiet' }, WRITERS_HINT[kind]));
  api('GET', 'writers').then(res => {
    ({ people } = res);
    if (!people.length) return;
    detail();
    el.replaceChildren(choice('Wer darf eintragen?', [['own', owner && owner !== user.name ? `Nur ${owner}` : 'Nur ich'], ['some', 'Ausgewählte'], ['players', 'Alle Mitspieler']], kind, v => { kind = v; detail(); changed(get()); }), more);
  }).catch(() => {});
  return { el, value: () => (people.length ? get() : value) };
}

// Ein Spiel an ein Wandtablet schicken
const TABLET_STATE = { free: '', busy: ' (belegt)', off: ' (nicht erreichbar)' };
const loadTablets = async () => (user.tablet || user.viewer ? [] : (await api('GET', 'tablets')).tablets);
async function sendGame(id, tablet) {
  const { name } = await api('POST', `games/${id}/tablet`, { tablet });
  toast(`Das Spiel öffnet sich gleich an „${name}“.`);
}
/** Knopf im laufenden Spiel, erscheint nur, wenn es Wandtablets gibt. */
function sendButton(id, close) {
  if (!can('tablet')) return null;
  const el = button('An Wandtablet schicken', attempt(async () => {
    const tablets = await loadTablets();
    close();
    const box = dialog('An Wandtablet schicken', h('p', { class: 'quiet' }, 'Das Spiel öffnet sich dort von selbst, und dort darf dann jeder eintragen. Hier geht es auch weiter.'),
      h('div', { class: 'stack' }, tablets.map(t => button(t.name + (t.game === id ? ' (zeigt dieses Spiel)' : TABLET_STATE[t.state]), attempt(async () => { await sendGame(id, t.id); box.close(); }), 'wide', { disabled: t.state !== 'free' }))));
  }), 'wide', { hidden: true });
  loadTablets().then(list => { el.hidden = !list.length; }).catch(() => {});
  return el;
}
function viewSetup(preset) {
  const [kind, start] = preset.split('-');
  const mode = kind === 'zufall' ? 'cricket' : kind;
  if (!MODES[mode]) { go('#'); return; }
  const c = { x01: { start: 501, in: 'single', out: 'double' }, cricket: { numbers: Darts.CRICKET, random: false }, shanghai: { rounds: 7 },
    clock: { rule: 'any', bull: true }, fox: { hits: 2, lead: 2, fox: null } }[mode];
  Object.assign(c, store.get('config-' + mode, {}));
  if (mode === 'x01' && +start) c.start = +start;
  if (mode === 'cricket') Object.assign(c, kind === 'zufall' ? { random: true, numbers: Darts.randomCricket() } : { random: false, numbers: Darts.CRICKET });
  let ids = store.get('lineup', user.player ? [user.player] : []).filter(id => players.some(p => p.id === id));
  const options = h('div', { class: 'options' });
  const crew = lineup(() => ids, {
    add: id => { ids = [...ids, id]; drawOptions(); }, remove: id => { ids = ids.filter(x => x !== id); drawOptions(); },
    order: next => { ids = next; drawOptions(); },
  });
  function drawOptions() {
    if (mode === 'x01') {
      options.replaceChildren(choice('Punkte', [301, 501, 701, 1001].map(n => [n, n]), c.start, v => { c.start = v; }),
        choice('Ausmachen', [['double', 'Doppel'], ['master', 'Doppel oder Triple'], ['single', 'Beliebig']], c.out, v => { c.out = v; }),
        choice('Anfangen', [['single', 'Beliebig'], ['double', 'Mit Doppel']], c.in, v => { c.in = v; }));
    } else if (mode === 'cricket') {
      const pick = random => { c.random = random; c.numbers = random ? Darts.randomCricket() : Darts.CRICKET; drawOptions(); };
      options.replaceChildren(choice('Zahlen', [[false, '15 bis 20'], [true, 'Zufallszahlen']], c.random, pick),
        h('div', { class: 'draw' }, c.numbers.map(n => h('b', {}, n === 25 ? 'Bull' : n))),
        ...(c.random ? [button('Neu auslosen', () => pick(true))] : []),
        h('p', { class: 'quiet' }, 'Jede dieser Zahlen und das Bull dreimal treffen. Danach gibt es dort Punkte, bis alle anderen die Zahl auch zu haben.'));
    } else if (mode === 'shanghai') {
      options.replaceChildren(choice('Runden', [[7, '1 bis 7'], [10, '1 bis 10'], [20, '1 bis 20']], c.rounds, v => { c.rounds = v; }),
        h('p', { class: 'quiet' }, 'In Runde 1 zählt nur die 1, in Runde 2 nur die 2 und so weiter. Einfach, Doppel und Triple in einer Aufnahme gewinnt sofort.'));
    } else if (mode === 'clock') {
      options.replaceChildren(choice('Was zählt', [['any', 'Jedes Feld'], ['jump', 'Doppel und Triple springen'], ['double', 'Nur Doppel'], ['triple', 'Nur Triple']], c.rule, v => { c.rule = v; }),
        choice('Zum Schluss', [[true, 'Bull'], [false, 'Die 20 reicht']], c.bull, v => { c.bull = v; }));
    } else {
      if (!ids.includes(c.fox)) c.fox = ids[0] ?? null;
      options.replaceChildren(...[ids.length > 0 && choice('Fuchs', ids.map(id => [id, nameOf(id)]), c.fox, v => { c.fox = v; }),
        choice('Treffer pro Feld', [[1, '1'], [2, '2']], c.hits, v => { c.hits = v; }),
        choice('Vorsprung', [[2, '2 Felder'], [3, '3 Felder'], [4, '4 Felder']], c.lead, v => { c.lead = v; }),
        h('p', { class: 'quiet' }, 'Der Fuchs läuft ab der 18 im Uhrzeigersinn um die Scheibe. Er gewinnt nach einer ganzen Runde, ein Jäger, sobald er ihn einholt.')].filter(Boolean));
    }
  }
  drawOptions();
  let place = 0, placesShown = '';
  const places = h('div', { class: 'options' });
  const drawPlaces = async () => {
    const tablets = can('tablet') ? await loadTablets() : [], key = JSON.stringify(tablets);
    if (key === placesShown) return;
    placesShown = key;
    if (!tablets.some(t => t.id === place && t.state === 'free')) place = 0;
    places.replaceChildren(...(tablets.length ? [choice('Spielen an', [[0, 'Diesem Gerät'], ...tablets.map(t => [t.id, t.name + TABLET_STATE[t.state], t.state !== 'free'])], place, v => { place = v; })] : []));
  };
  drawPlaces().catch(() => {});
  const writers = user.tablet ? null : writersPicker();
  const timer = setInterval(() => { if (document.visibilityState === 'visible') drawPlaces().catch(() => {}); }, 5000);
  leave = () => clearInterval(timer);
  const begin = attempt(async () => {
    if (!ids.length) throw new Failure('Bitte mindestens einen Spieler auswählen.');
    if (mode === 'fox' && ids.length < 2) throw new Failure('Die Fuchsjagd braucht mindestens zwei Spieler.');
    const { numbers, random, fox, ...keep } = c;
    store.set('config-' + mode, keep);
    store.set('lineup', ids);
    await startGame({ mode, config: { ...c, players: ids }, ...(writers ? { writers: writers.value() } : {}) }, async id => {
      remember(ids);
      if (place) await sendGame(id, place).catch(e => toast(`${e.message} Das Spiel ist hier geöffnet.`, true));
      go('#spiel/' + id);
    });
  });
  page('#', mode === 'x01' ? 'Neues Spiel' : MODES[mode], h('div', { class: 'setup' },
    h('section', {}, options, places, writers && writers.el),
    h('section', {}, h('div', { class: 'row' }, h('h2', {}, 'Reihenfolge'),
      button('Auslosen', () => { ids = ids.map(id => [Math.random(), id]).sort((a, b) => a[0] - b[0]).map(x => x[1]); crew.render(); drawOptions(); }, 'small')),
    crew.el)), h('div', { class: 'sticky' }, button('Spiel starten', begin, 'primary wide')));
}

// ---------- Spiel ----------

/** Abbrechen und löschen darf, wer das Spiel angelegt hat, und jeder Admin (g.mine). Eintragen darf, wer g.writes hat, alle anderen sehen zu. */
function askDelete(g) {
  confirmDialog('Spiel löschen?', 'Das Spiel und alle Würfe darin verschwinden endgültig, auch aus der Statistik.', 'Spiel löschen', async () => {
    await api('DELETE', 'games/' + g.id);
    store.del('pending-' + g.id);
    go(g.tournament ? cupHref(g.tournament) : g.status === 'open' ? '#' : '#verlauf');
  });
}

async function viewGame(id) {
  let alive = true, g, game, saving = false, dirty = false, sent = '', retry, spots = new Map(), padMode = '';
  let kind = store.get('input', 'board');
  seenGame = id;
  app.className = 'play';
  app.replaceChildren(loading());
  const pendingKey = 'pending-' + id;
  try { g = await api('GET', 'games/' + id); await meet(crewOf(g)); } catch (e) {
    if (user) { toast(e.message, true); go('#'); }
    return;
  }
  if (location.hash !== '#spiel/' + id) return;
  let effects = g.effects; // welche Animationen der Admin eingeschaltet hat
  const kept = store.get(pendingKey, null);
  if (kept && kept.rev === g.rev && g.writes) { g.events = kept.events; dirty = true; }
  if (g.status === 'aborted') { go('#auswertung/' + id); return; }

  // Bildschirm anlassen, solange das Spiel offen ist
  let lock = null;
  const awake = async () => { try { if (alive && document.visibilityState === 'visible') lock = await navigator.wakeLock.request('screen'); } catch { /* nicht überall möglich */ } };
  awake();
  document.addEventListener('visibilitychange', awake);
  const poll = setInterval(async () => {
    if (saving || dirty || (g.status !== 'open' && !game.canPlayOn()) || document.visibilityState !== 'visible') return;
    try {
      const rev = g.rev;
      let next = await api('GET', `games/${id}?rev=${rev}`);
      effects = next.effects;
      if (next.same && (next.writes !== g.writes || next.board_name !== g.board_name)) next = await api('GET', 'games/' + id); // Erlaubnis geändert oder an ein Wandtablet geschickt
      if (!next.same) await meet(crewOf(next));
      if (alive && !next.same && !saving && !dirty && g.rev === rev) { g = next; spots.clear(); if (!ended()) refresh(); }
    } catch (e) { if (alive && e.status === 404) gone(e); /* sonst nächster Versuch in 3 Sekunden */ }
  }, 3000);
  const turned = () => { if (alive && game && !game.over) refresh(); }; // Gerät gedreht
  window.addEventListener('resize', turned);
  leave = () => { alive = false; window.removeEventListener('resize', turned); clearInterval(poll); clearTimeout(retry); document.removeEventListener('visibilitychange', awake); if (lock) lock.release().catch(() => {}); };

  /** Das Spiel wurde auf einem anderen Gerät abgebrochen oder gelöscht. */
  function ended() {
    if (g.status !== 'aborted') return false;
    toast('Dieses Spiel wurde abgebrochen.', true);
    go('#auswertung/' + id);
    return true;
  }
  function gone(e) {
    toast(e.message, true);
    go(g.tournament ? cupHref(g.tournament) : '#');
  }

  const net = h('span', { class: 'net', role: 'status' });
  async function save() {
    if (saving) return;
    clearTimeout(retry);
    saving = true;
    while (dirty) {
      dirty = false;
      const payload = { rev: g.rev, events: g.events, status: g.status === 'aborted' ? 'aborted' : game.over ? 'done' : 'open', result: game.result() };
      sent = JSON.stringify(payload.events);
      try {
        const res = await api('PUT', 'games/' + id, payload);
        g.rev = res.rev;
        g.mine = res.mine;
        g.writes = res.writes;
        g.status = payload.status;
        net.textContent = '';
        if (alive && !dirty && g.status === 'done' && !g.writes) refresh(); // ab jetzt ist Korrigieren gesperrt
        if (dirty) store.set(pendingKey, { rev: g.rev, events: g.events }); else store.del(pendingKey);
      } catch (e) {
        if (e.status === 409 && e.data.game) {
          if (JSON.stringify(e.data.game.events) === sent) { g.rev = e.data.game.rev; dirty = true; continue; } // war doch angekommen
          g = e.data.game;
          dirty = false;
          store.del(pendingKey);
          spots.clear();
          if (!alive) toast(e.message, true);
          else if (!ended()) { toast(e.message, true); refresh(); }
        } else if ([400, 403, 404].includes(e.status)) {
          store.del(pendingKey);
          if (alive && e.status === 404) gone(e); else toast(e.message, true);
          if (e.status === 403) { // nicht gespeichert: wieder den Stand des Servers zeigen
            dirty = false;
            const stored = await api('GET', 'games/' + id).catch(() => null);
            if (stored) { g = stored; spots.clear(); if (alive && !ended()) refresh(); }
          }
        } else {
          dirty = true;
          net.textContent = 'Offline, wird nachgetragen';
          if (alive) retry = setTimeout(save, 4000);
          break;
        }
      }
    }
    saving = false;
  }
  function change(events) {
    g.events = events;
    dirty = true;
    store.set(pendingKey, { rev: g.rev, events });
    refresh();
    save();
  }
  function push(e, where) {
    if (!g.writes) return false;
    const no = game.refuse(e);
    if (no) { toast(no, true); return false; }
    if (where) spots.set(g.events.length, where);
    stopTreat(); // der nächste Dart hat Vorrang
    const before = game.current, bustsBefore = before.turns.filter(t => t.bust).length;
    const placed = game.places.length;
    change([...g.events, e]);
    if (game.playOn && game.places.length > placed && !game.over) toast(game.places.slice(placed).map((p, i) => `${nameOf(p)} ist fertig, Platz ${placed + i + 1}`).join('. '));
    if (typeof e === 'string' && before && game.players.get(before.id).turns.filter(t => t.bust).length > bustsBefore) {
      toast(`Überworfen. ${nameOf(before.id)} bleibt bei ${game.players.get(before.id).left}.`, true);
    }
    if (g.mode === 'x01' && typeof e === 'string' && !game.turn) {
      const cheer = cheersOf(game.players.get(before.id).turns.at(-1), g.config.out).find(kind => effects[switchOf(kind)]);
      if (cheer === 'feuerwerk') stopFireworks = fireworks(slot);
      else if (cheer) stopTreat = TREATS[cheer](slot, nameOf(before.id));
    }
    if (navigator.vibrate) navigator.vibrate(12);
    return true;
  }
  const describe = e => (typeof e === 'string' ? Board.speak(e) : { add: `${nameOf(e.p)} dazu`, rm: `${nameOf(e.p)} raus`, order: 'Reihenfolge', swap: 'Startspieler getauscht', on: 'Weiterspielen', end: 'Spielende' }[e.t]);
  let stopFireworks = () => {}, stopTreat = () => {};
  function undo() {
    if (!g.events.length || !g.writes) return;
    stopFireworks();
    stopTreat();
    spots.delete(g.events.length - 1);
    let left = g.events.slice(0, -1);
    // Bei der Summe zählt die Aufnahme als Ganzes, auch wenn 180 oder das Frühstück aus einzelnen Darts besteht
    const whole = kind === 'sum' && !game.turn && Darts.isDart(g.events.at(-1));
    while (whole && new Darts.Game(g.mode, g.config, left).turn) left = left.slice(0, -1);
    toast('Zurückgenommen: ' + (whole && game.last ? turnText(game.last) : describe(g.events.at(-1))));
    change(left);
  }

  // --- Eingaben ---
  const board = Board.input((e, where) => push(e, where));
  function numberPad() {
    let m = 'S';
    const mods = [['S', 'Einfach'], ['D', 'Doppel'], ['T', 'Triple']].map(([v, text]) => h('button', { type: 'button', class: 'mod ' + v, 'aria-pressed': v === m, onclick: () => set(v === m ? 'S' : v) }, text));
    const bull = h('button', { type: 'button', onclick: () => hit(m === 'D' ? 'D25' : 'S25') });
    const keys = Array.from({ length: 20 }, (_, i) => h('button', { type: 'button', 'data-n': i + 1, onclick: () => hit(m + (i + 1)) }, i + 1));
    bull.dataset.n = 25;
    const pad = h('div', { class: 'pad fields' }, h('div', { class: 'mods', role: 'group', 'aria-label': 'Ring' }, mods), h('div', { class: 'keys' }, keys, bull,
      h('button', { type: 'button', class: 'bull', 'data-n': 25, onclick: () => hit('D25') }, 'Bull'),
      h('button', { type: 'button', class: 'miss', onclick: () => hit('M') }, 'Daneben')));
    function set(v) { m = v; mods.forEach((b, i) => b.setAttribute('aria-pressed', 'SDT'[i] === m)); pad.dataset.m = m; bull.textContent = '25'; bull.disabled = m === 'T'; }
    const hit = e => { push(e); set('S'); };
    set('S');
    return { el: pad, update(targets) { for (const k of pad.querySelectorAll('[data-n]')) k.classList.toggle('off', !!targets && !targets.has(+k.dataset.n)); } };
  }
  /** Cricket-Tafel: je Seite eine Zeile. Wer dran ist, trägt direkt in seiner Zeile ein. */
  function tablePad() {
    const el = h('div', { class: 'tafel' });
    function update() {
      const numbers = [...g.config.numbers].sort((a, b) => (a === 25) - (b === 25) || b - a), sides = game.sides();
      const dead = n => sides.every(p => p.marks[n] >= 3);
      const key = (label, e, mark) => h('button', { type: 'button', 'aria-label': Board.speak(e), onclick: () => push(e) }, h('span', {}, label), mark);
      const rows = sides.map(p => {
        const on = game.members(p.id).includes(game.cur), place = placeOf(game, p);
        const cells = numbers.map(n => {
          const label = n === 25 ? (on ? 'SB' : 'B') : n, mark = markSvg(p.marks[n]);
          return h('div', { class: 'tf-col' + (dead(n) ? ' dead' : '') }, on
            ? [key(label, 'S' + n, mark), n !== 25 && key('D', 'D' + n), n !== 25 && key('T', 'T' + n), n === 25 && key('DB', 'D25')]
            : h('div', { class: 'tf-cell' }, h('span', {}, label), mark));
        });
        return h('div', { class: 'tf-row' + (on ? ' on' : ''), 'aria-current': on ? 'true' : null },
          h('div', { class: 'tf-name' }, h('strong', {}, sideName(game, p.id)), on && game.config.teams && h('small', {}, nameOf(game.cur) + ' wirft')),
          h('div', { class: 'tf-pts', 'aria-label': place ? `Platz ${place}` : p.points + ' Punkte' }, place ? place + '.' : p.points),
          on && h('button', { type: 'button', class: 'tf-out', 'aria-label': 'Daneben', onclick: () => push('M') }, 'OUT'),
          h('div', { class: 'tf-cells' }, cells));
      });
      el.replaceChildren(h('div', { class: 'tf-status', 'aria-live': 'polite' }, h('strong', { class: 'faces' }, picturesOf(game.cur), nameOf(game.cur)), throwBoxes(game), lastTurn(game)), ...rows);
      queueMicrotask(() => el.querySelector('.tf-row.on')?.scrollIntoView({ block: 'nearest' }));
    }
    return { el, update };
  }
  /** Eine Aufnahme auf einmal: Schnelltasten für häufige Summen, Ziffern, oder der Rest, der übrig bleibt. */
  function sumPad() {
    let value = '', busy = 0;
    const out = h('output', { 'aria-live': 'polite' });
    const type = d => { const next = String(+(value + d)); if (+next <= g.config.start) value = next; draw(); };
    const enter = s => {
      if (Date.now() - busy < 400) return; // ein Doppeltipp träfe schon den Nächsten
      const p = game.current, done = e => { const ok = Array.isArray(e) ? shoot(e) : push(e); if (ok) { busy = Date.now(); value = ''; draw(); } };
      if (s === 180 && p.in) { done(['T20', 'T20', 'T20']); return; } // geht nur so, also zählen auch die Treffer
      if (!s || s !== p.left || game.refuse('=' + s) || !Darts.canFinish(s, game.config.out, 3)) { done('=' + s); return; }
      const el = dialog('Ausgemacht', h('p', {}, 'Mit wie vielen Darts?'), h('div', { class: 'actions' }, [1, 2, 3].filter(n => Darts.canFinish(s, game.config.out, n))
        .map(n => button(String(n), () => { el.close(); done(`=${s}/${n}`); }, 'primary'))));
    };
    /** 1, 2 oder 3 lange gedrückt: mit so vielen Darts ausgemacht, ohne Eintippen und Nachfrage. */
    const finish = n => {
      const p = game.current;
      if (!finishable(game, n) || Date.now() - busy < 400) return;
      if (push(`=${p.left}/${n}`)) { busy = Date.now(); value = ''; draw(); }
    };
    const ok = () => { if (value) enter(+value); else toast('Erst die Punkte der Aufnahme eintippen.', true); };
    const rest = () => {
      const left = +value, scored = game.current.left - left;
      if (scored < 0) toast(`So viel Rest geht nicht, übrig sind ${game.current.left}.`, true);
      else if (left === 1 && game.config.out !== 'single') toast('Mit Rest 1 ist die Aufnahme überworfen. Bitte die geworfenen Punkte eintragen.', true);
      else enter(scored);
    };
    const key = (text, fn, props) => h('button', { type: 'button', onclick: fn, ...props }, text);
    const digit = d => {
      if (d > 3) return key(d, () => type(d));
      let timer, held = false;
      const off = () => { clearTimeout(timer); b.classList.remove('holding'); };
      const b = key(d, () => { if (!held) type(d); held = false; }, { class: 'hold', 'data-n': d, onpointerdown: ev => {
        off();
        held = false;
        if (ev.button || b.disabled || !finishable(game, d)) return;
        b.classList.add('holding');
        timer = setTimeout(() => { off(); held = true; finish(d); }, 600);
      }, onpointerup: off, onpointerleave: off, onpointercancel: off, oncontextmenu: ev => ev.preventDefault() });
      return b;
    };
    const restKey = key('Rest eintragen', rest, { class: 'rest-key', title: 'Die Zahl ist das, was nach der Aufnahme übrig bleibt' });
    const el = h('div', { class: 'pad sums' }, h('div', { class: 'sum-line' }, out, restKey), h('div', { class: 'sum-keys' },
      h('div', { class: 'keys quick', role: 'group', 'aria-label': 'Häufige Aufnahmen' }, [26, 81, 95, 41, 85, 120, 45, 100, 133, 60, 140, 180].map(n => key(n, () => enter(n), { 'aria-label': n + ' eintragen' }))),
      h('div', { class: 'keys', role: 'group', 'aria-label': 'Ziffern' }, [1, 2, 3, 4, 5, 6, 7, 8, 9].map(digit),
        key(icon('back1'), () => { value = value.slice(0, -1); draw(); }, { 'aria-label': 'Letzte Ziffer löschen' }), key(0, () => type(0)), key(icon('check'), ok, { class: 'ok', 'aria-label': 'Eintragen' }))));
    function draw() {
      const p = game && game.current;
      out.classList.toggle('prompt', !value);
      out.textContent = value || (!p ? '' : game.turn ? 'Diese Aufnahme hat mit einzelnen Würfen begonnen. Bitte auf der Scheibe oder im Zahlenfeld zu Ende eintragen.' : wayOut(game) || `${nameOf(p.id)} wirft, Punkte eintippen`);
      const can = game ? [1, 2, 3].filter(n => finishable(game, n)) : []; // nur womit der Rest wirklich zu schaffen ist
      for (const b of el.querySelectorAll('.hold')) b.classList.toggle('can', can.includes(+b.dataset.n));
      if (can.length && !value) out.append(h('small', {}, `Geschafft? ${can.length > 1 ? `${can.slice(0, -1).join(', ')} oder 3` : '3'} gedrückt halten`));
      for (const b of el.querySelectorAll('button')) b.disabled = !!(game && game.turn);
      if (!value) restKey.disabled = true;
    }
    return { el, update: draw };
  }
  const pads = { board, fields: numberPad(), sum: sumPad(), table: tablePad() };

  // --- Aufbau ---
  const scores = h('section', { class: 'scores', 'aria-label': 'Spielstand' }), entry = h('section', { class: 'entry', 'aria-label': 'Eingabe' }), slot = h('div', { class: 'slot' });
  const undoText = h('span'), undoButton = button([icon('undo'), undoText], () => {
    if (!game.over) { undo(); return; }
    // Nach dem Ende drückt das leicht jemand, der nur gehen will
    confirmDialog(undoText.textContent + '?', 'Das Spiel ist beendet. Danach läuft es weiter, bis wieder jemand gewinnt.', 'Zurücknehmen', undo);
  }), nextButton = button('Nächster', () => {
    // Nicht geworfene oder abgeprallte Darts zählen als daneben
    const events = [...g.events];
    for (let i = game.dartsLeft; i > 0; i--) events.push('M');
    change(events);
  });
  function shoot(darts) {
    for (const e of darts) { if (!push(e)) return false; if (!game.turn) break; }
    return true;
  }
  // Ganze Aufnahme mit einem Tipp: „Frühstück“ (5, 20, 1) und 180. Nach Überwerfen oder Sieg zählt kein
  // weiterer Dart, sonst landete er schon beim nächsten Spieler.
  const shots = g.mode === 'x01' ? [['Frühstück', ['S5', 'S20', 'S1'], '5, 20 und 1 eintragen'], ['180', ['T20', 'T20', 'T20'], 'Dreimal Triple 20 eintragen']].map(([label, darts, hint]) =>
    button(label, () => shoot(darts), 'shot', { title: hint })) : [];
  const title = h('h1');
  const kinds = [['board', 'Scheibe'], ['fields', 'Zahlenfeld'], ...(g.mode === 'x01' ? [['sum', 'Summe']] : []), ...(g.mode === 'cricket' ? [['table', 'Tafel']] : [])];
  if (!kinds.some(k => k[0] === kind)) kind = 'board';
  const looking = h('p', { class: 'looking', role: 'status' });
  entry.append(slot, choice('Eingabe', kinds, kind, v => { kind = v; store.set('input', v); refresh(); }), h('div', { class: 'under' }, looking, shots, undoButton, nextButton));
  app.replaceChildren(h('header', { class: 'bar' }, iconButton('back', 'Zur Übersicht', () => go('#')), clubLogo(), title, net,
    iconButton('people', 'Spieler und Spiel', manage)), scores, entry);

  const onlyLooking = () => (user.tablet ? 'Dieses Spiel gehört nicht zu diesem Wandtablet, hier kannst du nur zusehen.'
    : `Du siehst zu. Eintragen ${g.owner ? `darf ${g.owner} und` : 'dürfen Admins und'} wer dafür bestimmt ist.`);
  function manage() {
    if (!g.tournament && !g.mine) {
      const el = dialog('Dieses Spiel', h('p', {}, g.writes ? 'Du darfst hier eintragen. Spieler ändern, abbrechen und löschen kann nur, wer das Spiel angelegt hat, oder ein Admin.' : onlyLooking()),
        h('div', { class: 'actions' }, g.writes && game.playOn && !game.over && button('Spiel jetzt beenden', () => { el.close(); push({ t: 'end' }); }), button('Fertig', () => el.close(), 'primary')), fixLink(), g.writes && !game.over && sendButton(g.id, () => el.close()));
      return;
    }
    if (g.tournament) {
      const el = dialog('Turnierspiel', h('p', {}, 'In einem Turnierspiel bleiben die Spieler fest. Wer nicht mehr antritt, verliert im Turnierplan kampflos.'), !g.writes && !game.over && h('p', {}, onlyLooking()),
        h('div', { class: 'actions' }, g.deletable && button('Spiel löschen', () => { el.close(); askDelete(g); }, 'danger'), g.mine && !game.over && button('Spiel abbrechen', () => { el.close(); askAbort(); }, 'danger'), button('Zum Turnier', () => go('#turnier/' + g.tournament), 'primary')), fixLink(), g.writes && !game.over && sendButton(g.id, () => el.close()));
      return;
    }
    const crew = lineup(() => game.order, {
      add: p => push({ t: 'add', p }), remove: p => push({ t: 'rm', p }),
      order: o => { if (o.join() !== game.order.join()) push({ t: 'order', o }); },
    }, p => (game.places.includes(p) ? `fertig, Platz ${game.places.indexOf(p) + 1}` : p === game.cur && !game.over ? 'wirft gerade' : ''));
    const writers = !user.tablet && !game.over && writersPicker(g.writers, g.owner, attempt(async v => { g.writers = (await api('PUT', `games/${id}/writers`, { writers: v })).writers; }));
    const el = dialog('Spieler im Spiel', crew.el, h('p', { class: 'quiet' }, 'Wer rausgenommen wird, behält seine Würfe in der Statistik. Kommt er zurück, macht er mit seinem alten Stand weiter.'), writers && writers.el,
      h('div', { class: 'actions' }, g.deletable && button('Spiel löschen', () => { el.close(); askDelete(g); }, 'danger'), game.playOn ? !game.over && button('Spiel jetzt beenden', () => { el.close(); push({ t: 'end' }); }) : g.mine && !game.over && button('Spiel abbrechen', () => { el.close(); askAbort(); }, 'danger'), button('Fertig', () => el.close(), 'primary')), fixLink(), !game.over && sendButton(g.id, () => el.close()));
  }

  function askAbort() {
    confirmDialog('Spiel abbrechen?', `Das Spiel endet ohne Sieger${g.tournament ? ' und kann im Turnier neu gestartet werden' : ''}. Alle Würfe bleiben für die Auswertung gespeichert.`, 'Spiel abbrechen', async () => {
      g.status = 'aborted';
      dirty = true;
      await save();
      if (dirty) { g.status = 'open'; throw new Failure('Keine Verbindung. Bitte gleich noch einmal probieren.'); }
      if (g.status !== 'aborted') throw new Failure('Inzwischen wurde weitergeworfen. Bitte noch einmal auf Abbrechen tippen.');
      go(g.tournament ? cupHref(g.tournament) : '#auswertung/' + id);
    });
  }

  function refresh() {
    game = new Darts.Game(g.mode, g.config, g.events);
    title.textContent = gameTitle(g);
    const duel = kind === 'sum' && g.writes && !game.over && !game.turn && !game.playOn && game.sides().length === 2; // zu zweit beide groß nebeneinander
    scores.replaceChildren(...(duel ? [drawDuel()] : drawScores(game, effects)));
    queueMicrotask(showCurrent); // erst messen, wenn auch die Eingabe darunter steht
    const last = g.events.at(-1), shows = g.writes ? kind : 'board'; // wer zusieht, sieht die Darts auf der Scheibe
    const what = last && typeof last !== 'string' ? 'Schritt' : last && !Darts.isDart(last) || kind === 'sum' && !game.turn ? 'Aufnahme' : 'Wurf';
    undoText.textContent = !game.over ? what + ' zurück' : what === 'Aufnahme' ? 'Letzte Aufnahme zurücknehmen' : `Letzten ${what} zurücknehmen`;
    undoButton.disabled = !g.events.length || !g.writes || !g.mine && ['add', 'rm', 'order', 'swap'].includes(last.t);
    const near = kind === 'sum' && g.writes && g.mode === 'x01' && !game.over && !game.turn && game.current.left < 180;
    scores.classList.toggle('can-finish', near && finishable(game)); // Rest des Werfers in Grün
    scores.classList.toggle('no-finish', near && !finishable(game)); // und in Rot, wenn drei Darts nicht reichen
    entry.classList.toggle('looks', !g.writes);
    looking.hidden = g.writes;
    looking.textContent = g.writes ? '' : onlyLooking();
    nextButton.hidden = kind === 'sum' && !game.turn;
    nextButton.disabled = game.over;
    for (const b of shots) b.disabled = game.over || !!game.turn; // nur für eine ganze Aufnahme
    if (shots.length) shots[1].hidden = kind === 'sum'; // steht dort bei den Schnelltasten
    entry.classList.toggle('finished', game.over);
    app.classList.toggle('tafel-on', shows === 'table' && !game.over);
    if (game.over) {
      padMode = '';
      slot.replaceChildren(finishPanel());
      return;
    }
    if (padMode !== shows) { padMode = shows; slot.replaceChildren(pads[shows].el); slot.dataset.kind = shows; }
    let targets = null;
    if (g.mode === 'cricket') targets = new Set(g.config.numbers.filter(n => game.active().some(p => p.marks[n] < 3) || game.order.length === 1 && game.current.marks[n] < 3));
    else if (g.mode !== 'x01') targets = new Set([game.target(game.current)]);
    // Bis zum ersten eigenen Dart bleiben die Treffer des Vorwerfers auf der Scheibe
    const shown = game.turn || game.last, darts = (shown && shown.darts) || [];
    pads[shows].update(targets, darts.map((d, i) => ({ e: d.e, at: spots.get(g.events.length - darts.length + i) })), !game.turn);
  }
  /** Spielstand an den Platz anpassen: In der Liste steht nie ein halber Name. */
  function showCurrent() {
    scores.classList.remove('solo', 'tight', 'pairs', 'paged');
    scores.scrollTop = 0;
    const past = scores.querySelector('.past');
    while (past && past.firstChild && past.scrollHeight > past.clientHeight) past.firstChild.remove(); // nur so viele Aufnahmen, wie Platz haben
    const row = scores.querySelector('.cur'), now = scores.querySelector('.now');
    if (!row || !now) return;
    const rows = [...row.parentElement.children], at = rows.indexOf(row), full = () => scores.scrollHeight > scores.clientHeight;
    rows.forEach(li => { li.style.order = ''; li.style.height = ''; });
    if (!row.matches('.others li') || !full()) return;
    // Der Werfer steht schon groß darüber. In der Liste bleiben die anderen, der Nächste zuerst
    if (rows.length > 1) { scores.classList.add('solo'); rows.forEach((li, i) => { li.style.order = (i - at + rows.length) % rows.length; }); }
    if (full()) scores.classList.add('tight');
    if (full() && rows.length > 3 && scores.clientWidth >= 320) scores.classList.add('pairs');
    if (!full()) return;
    // Reicht es immer noch nicht: so viele ganze Zeilen, wie passen, der Rest rastet beim Scrollen ein
    const head = now.getBoundingClientRect().height, room = scores.getBoundingClientRect().height - head, one = rows.find(li => li.offsetHeight).offsetHeight;
    scores.classList.add('paged');
    scores.style.scrollPaddingTop = head + 'px';
    for (const li of rows) li.style.height = room / Math.max(1, Math.floor(room / one)) + 'px';
  }
  // Im Turnier zählen beim Zweier-Kopf auch die früheren Legs derselben Paarung
  let cup = null;
  async function loadCup() {
    const t = await api('GET', 'tournaments/' + g.tournament), before = t.games.filter(x => x.match === g.match && x.id < id && x.status === 'done');
    const legs = await Promise.all(before.map(x => api('GET', 'games/' + x.id)));
    cup = { legs: t.legs, past: legs.map(x => new Darts.Game(x.mode, x.config, x.events)) };
    if (alive && !game.over) refresh();
  }
  const fixTurn = t => correctDialog(g, { p: t.p, nr: game.players.get(t.p).turns.indexOf(t) }, async res => {
    if (!alive || !g.events.length) return;
    spots.clear();
    change(res.events);
  });
  const fixLink = () => can('correct') && g.events.length > 0 && button('Würfe korrigieren', () => go('#auswertung/' + id), 'wide');
  /** Spielstand für zwei: beide Seiten groß, darunter ihre Werte und die letzten Aufnahmen. */
  function drawDuel() {
    // Die Plätze bleiben fest, auch wenn der andere beginnt
    const place = p => (g.tournament ? Math.min(...game.members(p.id)) : g.config.players.indexOf(p.id) + 1 || 99);
    const sides = game.sides().sort((a, b) => place(a) - place(b)), on = p => game.members(p.id).includes(game.cur);
    const turns = sides.map(p => game.sideTurns(p));
    const avg = list => { const darts = list.reduce((a, t) => a + Darts.used(t), 0); return darts ? (list.reduce((a, t) => a + t.score, 0) * 3 / darts).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '–'; };
    const earlier = p => (cup ? cup.past.flatMap(x => { const mine = x.sides().find(q => game.members(p.id).includes(q.id)); return mine ? x.sideTurns(mine) : []; }) : []);
    const cells = (p, own) => {
      const all = [...earlier(p), ...own], count = (from, to) => all.filter(t => t.score >= from && t.score < to).length;
      return h('dl', {}, [['100+', count(100, 140)], ['140+', count(140, 180)], ['180', count(180, 181)],
        ...(g.tournament ? [['Ø Spiel', avg(all)], ['Ø Leg', avg(own)]] : [['Ø', avg(own)], ['Ø erste 9', avg(own.slice(0, 3))]]),
        ['Höchste', all.length ? Math.max(...all.map(t => t.score)) : '–']].map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))));
    };
    const legs = p => cup.past.filter(x => x.winners.some(w => game.members(p.id).includes(w))).length;
    const head = p => h('div', { class: 'seat' + (on(p) ? ' on' : ''), 'aria-current': on(p) ? 'true' : null },
      h('div', { class: 'who' }, game.members(p.id).map(photoOf), h('span', {}, sideName(game, p.id)), inMadhouse(game, p, effects) && houseSign()), h('strong', {}, bigNumber(p.left)), game.config.teams && h('small', {}, on(p) ? `${nameOf(game.cur)} wirft` : ''));
    const out = { double: 'Doppel aus', master: 'Doppel oder Triple aus', single: 'Beliebig aus' }[game.config.out];
    // Rest nach jeder Aufnahme
    const rows = turns.map((list, i) => { let left = game.config.start; return list.map(t => ({ left: left -= t.score, t })); });
    const said = r => r && (can('correct') && r.t !== game.turn ? h('button', { type: 'button', class: 'fix', 'aria-label': `${nameOf(r.t.p)}, ${turnText(r.t)}, korrigieren`, onclick: () => fixTurn(r.t) }, r.t.bust ? 'über' : r.t.score) : r.t.bust ? 'über' : r.t.score);
    const past = Array.from({ length: Math.max(...turns.map(t => t.length)) }, (_, i) => i).slice(-10).map(i => {
      const [a, b] = rows.map(r => r[i]);
      return h('li', {}, h('span', {}, said(a)), h('b', {}, a && a.left), h('i', {}, (i + 1) * 3), h('b', {}, b && b.left), h('span', {}, said(b)));
    });
    return h('div', { class: 'duel' }, h('div', { class: 'duel-in' }, h('div', { class: 'heads', 'aria-live': 'polite' }, head(sides[0]),
      h('div', { class: 'mid' }, cup ? [h('span', {}, 'Legs'), h('b', {}, `${legs(sides[0])} : ${legs(sides[1])}`)] : h('span', {}, out)), head(sides[1])),
    h('div', { class: 'cells' }, cells(sides[0], turns[0]), cells(sides[1], turns[1])),
    g.mine && !g.tournament && game.canSwap() ? button([icon('swap'), 'Startspieler tauschen'], () => push({ t: 'swap' }), 'wide swap') : h('ol', { class: 'past', 'aria-label': 'Letzte Aufnahmen' }, past)));
  }
  function finishPanel() {
    const solo = game.players.size === 1;
    return h('div', { class: 'finish' },
      h('h2', {}, solo ? 'Geschafft' : outcome(g, game.winners)),
      h('p', {}, game.shanghai ? 'Mit einem Shanghai: Einfach, Doppel und Triple in einer Aufnahme.' : game.summary(game.players.get(game.winners[0]))),
      game.playOn && h('ol', { class: 'places' }, game.ranking().map((p, i) => h('li', {}, h('b', {}, `${i + 1}.`), h('span', {}, nameOf(p.id)), h('small', {}, game.summary(p))))),
      g.writes && game.canPlayOn() && button('Um die Plätze weiterspielen', () => { if (push({ t: 'on' }) && !game.over && game.places.length < 2) toast('Vorher aufhören geht oben rechts über das Spieler-Symbol'); }, 'primary wide'),
      g.status === 'done' && !g.writes && h('p', { class: 'quiet' }, user.tablet ? 'Korrigieren geht am Tablet nur in den ersten 10 Minuten nach dem Ende.' : 'Korrigieren kann jetzt nur, wer das Spiel angelegt hat, oder ein Admin.'),
      g.tournament ? tournamentNext() : g.writes && can('games') && button('Revanche', attempt(async () => {
        const config = { ...g.config, players: [...game.order.slice(1), game.order[0]] };
        if (config.random) config.numbers = Darts.randomCricket();
        const { people } = user.tablet ? { people: [] } : await api('GET', 'writers'), kept = g.writers || [];
        await startGame({ mode: g.mode, config, writers: kept === 'players' ? kept : kept.filter(x => people.some(p => p.id === x)) }, next => go('#spiel/' + next));
      }), game.canPlayOn() ? 'wide' : 'primary wide'),
      !g.tournament && button('Fertig', () => go('#'), g.writes && can('games') ? 'wide' : 'primary wide'), button('Auswertung ansehen', () => go('#auswertung/' + id), 'wide'));
  }
  /** Nach einem Turnierspiel: nächstes Leg derselben Paarung oder zurück zum Plan. */
  function tournamentNext() {
    const box = h('div', { class: 'stack' });
    const toPlan = cls => button('Zum Turnier', () => go(cupHref(g.tournament)), cls);
    box.append(toPlan('primary wide'));
    (async () => {
      while (saving || dirty) { // erst muss das Ergebnis gespeichert sein
        await new Promise(done => setTimeout(done, 100));
        if (!alive || !game.over) return;
      }
      const t = await api('GET', 'tournaments/' + g.tournament), m = Tournament.plan(t).matches.find(x => x.key === g.match);
      if (!m || !box.isConnected) return;
      const standing = `${cupName(t, m.a)} ${m.legs[0]} : ${m.legs[1]} ${cupName(t, m.b)}`;
      // Am Tablet neben der Scheibe geht es ohne Umweg über den Plan mit der nächsten Paarung weiter
      const slot = m.winner && Tournament.plan(t).boards.find(b => b.nr === g.board), next = slot && slot.match && enters(t, slot.match) ? slot.match : null;
      if (m.winner) box.replaceChildren(h('p', {}, h('strong', {}, `${m.name}: ${standing}`)),
        ...(next && !next.open ? [h('p', {}, `Als Nächstes an ${boardName(t, slot.nr)}: ${cupName(t, next.a)} gegen ${cupName(t, next.b)}`), button('Nächstes Spiel starten', attempt(() => startMatch(t, next)), 'primary wide')] : []), toPlan(next && !next.open ? 'wide' : 'primary wide'));
      else box.replaceChildren(...[h('p', {}, h('strong', {}, standing)), enters(t, m) && button('Nächstes Leg', attempt(() => startMatch(t, m)), 'primary wide'), toPlan('wide')].filter(Boolean));
    })().catch(() => {});
    return box;
  }
  refresh();
  if (dirty) save();
  if (g.tournament && g.mode === 'x01') loadCup().catch(() => {});
}

/** Aufnahme als Text, z. B. "T20 20 5". */
const turnText = t => (t.sum !== undefined ? (t.bust ? `${t.sum}, überworfen` : String(t.sum)) : t.darts.map(d => shortDart(d.e)).join(' ') + (t.bust ? ', überworfen' : ''));
const shortDart = e => (e === 'M' ? '0' : e === 'D25' ? 'Bull' : e[0] === 'S' ? e.slice(1) : e);

/** Die drei Felder für die laufende Aufnahme. */
function throwBoxes(game) {
  return h('div', { class: 'throws' }, [0, 1, 2].map(i => {
    const d = game.turn && game.turn.darts[i];
    return h('span', { class: d ? (d.e === 'M' ? 'missed' : 'thrown') : 'free' }, d ? shortDart(d.e) : '');
  }));
}

/** Die zuletzt beendete Aufnahme, damit sie nach dem Wechsel sichtbar bleibt. */
function lastTurn(game) {
  const t = game.last;
  if (!t) return null;
  const counts = ['x01', 'cricket', 'shanghai'].includes(game.mode) && t.sum === undefined && !t.bust;
  return h('div', { class: 'last' }, h('span', {}, `Zuletzt ${nameOf(t.p)}`), h('b', {}, turnText(t) + (counts ? ` = ${t.score}` : '')));
}

/** Kann der Werfer mit dieser Aufnahme ausmachen? */
const finishable = (game, darts = 3) => game.mode === 'x01' && !game.over && !game.turn && game.current.in && Darts.canFinish(game.current.left, game.config.out, darts);
/** Was es zum Ausmachen oder Anfangen zu wissen gibt, sonst "". */
function wayOut(game) {
  const p = game.current, way = p.in ? Darts.checkout(p.left, game.config.out, game.dartsLeft) : null;
  return !p.in ? 'Erst ein Doppel treffen, dann zählt es' : way ? 'Ausmachen: ' + way.map(shortDart).join('  ') : '';
}
/** Vierstellig etwas kleiner, sonst passt 1001 ohne schmale Schrift nicht neben den Rest. */
const bigNumber = n => (String(n).length > 3 ? h('span', { class: 'long' }, n) : n);
/** Platz dessen, der beim Weiterspielen schon fertig ist, sonst 0. */
const placeOf = (game, p) => (game.playOn ? game.places.indexOf(p.id) + 1 : 0);
function drawScores(game, effects) {
  const cur = game.current, out = [];
  const turnScore = game.turn ? game.turn.score : 0;
  if (!game.over) {
    let big, note = '';
    if (game.mode === 'x01') {
      big = cur.left;
      note = wayOut(game);
    } else if (game.mode === 'cricket') { big = ''; note = `${cur.points} Punkte`; } else {
      const t = game.target(cur);
      big = t === 25 ? 'Bull' : t;
      note = game.mode === 'shanghai' ? `Runde ${game.rounds(cur) + 1} von ${game.config.rounds}, ${cur.points} Punkte`
        : game.mode === 'clock' ? ({ any: 'Jedes Feld zählt', jump: 'Doppel und Triple springen', double: 'Nur Doppel', triple: 'Nur Triple' })[game.config.rule]
          : `${cur.fox ? 'Fuchs' : `Jäger, ${game.players.get(game.config.fox).pos - cur.pos} Felder dahinter`}${game.config.hits > 1 ? `, Treffer ${cur.hits} von ${game.config.hits}` : ''}`;
    }
    out.push(h('div', { class: 'now' + (game.mode === 'cricket' ? ' compact' : ''), 'aria-live': 'polite' }, h('div', { class: 'name faces' }, picturesOf(cur.id), h('span', {}, nameOf(cur.id), clubOf(cur.id)), inMadhouse(game, cur, effects) && houseSign()), h('div', { class: 'big' }, bigNumber(big)),
      throwBoxes(game), h('div', { class: 'note' }, note), game.mode === 'x01' && h('div', { class: 'sum' }, turnScore ? `+${turnScore}` : ''), lastTurn(game)));
  }
  if (game.mode === 'cricket') out.push(cricketTable(game));
  else {
    const value = p => ({ x01: p.left, shanghai: p.points }[game.mode] ?? (game.mode === 'fox' ? p.fox ? `${p.pos}/20` : `−${Math.max(0, game.players.get(game.config.fox).pos - p.pos)}` : (p.pos > 20 ? 'Bull' : p.pos)));
    out.push(h('ol', { class: 'others' }, game.sides().map(p => {
      const last = game.sideTurns(p).filter(t => t !== game.turn).at(-1), on = !game.over && game.members(p.id).includes(game.cur);
      const place = placeOf(game, p);
      return h('li', { class: (on ? 'cur' : '') + (game.winners.includes(p.id) ? ' won' : ''), 'aria-current': on ? 'true' : null },
        inMadhouse(game, p, effects) ? h('span', { class: 'im-haus' }, game.members(p.id).map(photoOf), h('span', {}, sideName(game, p.id)), houseSign())
          : h('span', {}, game.members(p.id).map(photoOf), sideName(game, p.id), p.fox && h('i', {}, 'Fuchs')), h('small', {}, place ? game.summary(p) : last ? turnText(last) : ''), h('b', { 'aria-label': place ? `Platz ${place}` : null }, place ? place + '.' : value(p)));
    })));
  }
  return out;
}
/** Cricket-Markierung: Strich, Kreuz, Kreis mit Kreuz. */
function markSvg(n) {
    const s = Board.svg('svg', { viewBox: '0 0 24 24', class: 'mark m' + n, role: 'img', 'aria-label': `${n} von 3` });
    if (n > 0) s.append(Board.svg('path', { d: 'M6 18 18 6' }));
    if (n > 1) s.append(Board.svg('path', { d: 'M6 6l12 12' }));
    if (n > 2) s.append(Board.svg('circle', { cx: 12, cy: 12, r: 10 }));
    return s;
}

function cricketTable(game) {
  const all = game.sides();
  return h('div', { class: 'scroll' }, h('table', { class: 'cricket' }, h('thead', {}, h('tr', {}, h('th', {}, h('span', { class: 'sr' }, 'Spieler')),
    game.config.numbers.map(n => h('th', { scope: 'col', class: all.every(p => p.marks[n] >= 3) ? 'dead' : '' }, n === 25 ? 'Bull' : n)), h('th', { scope: 'col' }, 'Punkte'))),
  h('tbody', {}, all.map(p => h('tr', { class: !game.over && game.members(p.id).includes(game.cur) ? 'cur' : '' }, h('th', { scope: 'row', class: game.config.teams ? 'team' : '' }, sideName(game, p.id)),
    game.config.numbers.map(n => h('td', {}, markSvg(p.marks[n]))), h('td', { class: 'pts', 'aria-label': placeOf(game, p) ? `Platz ${placeOf(game, p)}` : null }, placeOf(game, p) ? placeOf(game, p) + '.' : p.points))))));
}

// ---------- Diagramme ----------

/** Linien mit Fadenkreuz. series: [{name, slot, points: [[x, y], ...]}], xText(x): Beschriftung des Punkts. */
/** print: feste Breite fürs Papier, dort unterscheiden sich die Linien auch durch ihr Muster.
    fit: Die Skala beginnt knapp unter dem kleinsten Wert statt bei 0. ends: Namen am Ende der Linien statt darüber.
    Eine Linie mit "faint" tritt zurück und zeigt dafür jeden Punkt. */
function lineChart(series, { xText, yText = v => v, label, print = 0, fit = false, ends = false }) {
  const box = h('figure', { class: 'chart' }), tip = h('div', { class: 'tip', hidden: true });
  const draw = () => {
    const W = print || Math.max(260, box.clientWidth), H = ends ? 260 : 220, L = 40, B = 24, T = 10;
    const short = name => (name.length > 12 ? name.slice(0, 11).trim() + '…' : name);
    const Rr = ends ? 20 + 8 * Math.max(...series.map(l => short(l.name).length)) : 12;
    const xs = [...new Set(series.flatMap(s => s.points.map(p => p[0])))].sort((a, b) => a - b), ys = series.flatMap(s => s.points.map(p => p[1]));
    const max = Math.max(...ys, fit ? 0 : 1), min = fit ? Math.min(...ys) : 0;
    const step = [...(fit ? [.1, .2, .5] : []), 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500].find(s => (max - min) / s <= (fit ? 4 : 5)) || 1000;
    const low = Math.floor(min / step), high = Math.max(Math.ceil(max / step), low + 1), bottom = low * step, top = high * step;
    const x = v => L + (xs.length < 2 ? 0.5 : (v - xs[0]) / (xs.at(-1) - xs[0])) * (W - L - Rr), y = v => T + (1 - (Math.max(bottom, v) - bottom) / (top - bottom)) * (H - T - B);
    const s = Board.svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': label });
    for (let i = low; i <= high; i++) {
      const v = +(i * step).toFixed(1);
      s.append(Board.svg('line', { x1: L, x2: W - Rr, y1: y(v), y2: y(v), class: i > low ? 'grid' : 'axis' }), Board.svg('text', { x: L - 8, y: y(v) + 4, class: 'tick end' }, String(fit ? Stats.num(v, step < 1 ? 1 : 0) : yText(v))));
    }
    s.append(Board.svg('text', { x: L, y: H - 5, class: 'tick' }, xText(xs[0])));
    if (xs.length > 1) s.append(Board.svg('text', { x: W - Rr, y: H - 5, class: 'tick end' }, xText(xs.at(-1))));
    const cross = Board.svg('line', { y1: T, y2: H - B, class: 'cross', visibility: 'hidden' });
    s.append(cross);
    const names = [];
    for (const l of series) {
      if (l.points.length > 1) s.append(Board.svg('polyline', { points: l.points.map(p => `${x(p[0])},${y(p[1])}`).join(' '), class: `line s${l.slot}${l.faint ? ' faint' : ends ? ' trend' : ''}` }));
      if (l.faint) { s.append(...l.points.map(p => Board.svg('circle', { cx: x(p[0]), cy: y(p[1]), r: 2.5, class: `dot faint s${l.slot}` }))); continue; }
      const e = l.points.at(-1);
      if (ends) names.push([short(l.name), y(e[1]) + 4]);
      s.append(Board.svg('circle', { cx: x(e[0]), cy: y(e[1]), r: 4.5, class: `dot s${l.slot}` }));
    }
    // Namen auseinanderrücken, wenn Linien dicht beieinander enden
    names.sort((a, b) => a[1] - b[1]);
    names.forEach((n, i) => { if (i) n[1] = Math.max(n[1], names[i - 1][1] + 16); });
    for (let i = names.length - 1, room = H - B; i >= 0; i--, room -= 16) names[i][1] = Math.min(names[i][1], room);
    s.append(...names.map(([name, at]) => Board.svg('text', { x: W - Rr + 10, y: at, class: 'end-name' }, name)));
    const hover = ev => {
      const px = (ev.clientX - s.getBoundingClientRect().left) * W / s.getBoundingClientRect().width;
      const near = xs.reduce((a, b) => (Math.abs(x(b) - px) < Math.abs(x(a) - px) ? b : a));
      cross.setAttribute('x1', x(near)); cross.setAttribute('x2', x(near)); cross.setAttribute('visibility', 'visible');
      tip.replaceChildren(h('strong', {}, xText(near)), ...series.map(l => [l, l.points.find(p => p[0] === near)]).filter(r => r[1])
        .map(([l, p]) => h('div', {}, h('i', { class: 'key s' + l.slot }), h('b', {}, yText(p[1])), series.length > 1 ? ' ' + l.name : '')));
      tip.hidden = false;
      tip.style.left = Math.min(W - tip.offsetWidth, Math.max(0, x(near) - tip.offsetWidth / 2)) + 'px';
    };
    s.addEventListener('pointermove', hover);
    s.addEventListener('pointerdown', hover);
    s.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
    box.replaceChildren(...[series.length > 1 && !ends && h('figcaption', { class: 'legend' }, series.map(l => h('span', {}, print ? Board.svg('svg', { viewBox: '0 0 34 8', width: 34, height: 8 }, Board.svg('line', { x1: 0, x2: 34, y1: 4, y2: 4, class: 'line s' + l.slot })) : h('i', { class: 'key s' + l.slot }), l.name))), s, tip].filter(Boolean));
  };
  if (print) { draw(); return box; }
  let width = 0;
  new ResizeObserver(() => { if (box.clientWidth !== width) { width = box.clientWidth; draw(); } }).observe(box);
  return box;
}
const facts = rows => h('dl', { class: 'facts' }, rows.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))));
function table(head, rows, cls = '') {
  return h('div', { class: 'scroll' }, h('table', { class: 'data ' + cls }, h('thead', {}, h('tr', {}, head.map(t => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, rows.map(r => h('tr', {}, r.map((c, i) => h(i ? 'td' : 'th', i ? {} : { scope: 'row' }, c ?? '')))))));
}
function hitMap(hits) {
  const all = Object.entries(hits).sort((a, b) => b[1] - a[1]), total = all.reduce((a, x) => a + x[1], 0);
  if (!total) return h('p', { class: 'quiet' }, 'Keine einzelnen Würfe gespeichert. Summen haben kein Feld, darum bleibt das Trefferbild leer.');
  return h('div', { class: 'hitmap' }, Board.heat(hits), table(['Feld', 'Würfe', 'Anteil'], all.slice(0, 8).map(([e, n]) => [Board.speak(e), n, Stats.num(n / total * 100, 1, ' %')])));
}

// ---------- Feuerwerk und Frühstück ----------

/** Zeichenfläche über der Scheibe (ohne Scheibe über der Eingabe). Liegt nur obenauf, weiterwerfen geht dabei.
    paint(c, Breite, Höhe, Zeit seit Beginn in ms). Gibt eine Funktion zurück, die alles vorzeitig beendet. */
function overlay(slot, duration, paint) {
  document.querySelector('.fireworks')?.remove();
  const canvas = h('canvas', { class: 'fireworks', 'aria-hidden': 'true' }), c = canvas.getContext('2d');
  const start = performance.now();
  document.body.append(canvas);
  const draw = now => {
    if (!canvas.isConnected) return;
    if (now - start > duration || !slot.isConnected) { canvas.remove(); return; }
    const r = (slot.querySelector('.board-box') || slot).getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const w = Math.round(r.width), t = Math.round(r.height);
    const [cw, ch] = [Math.round(w * dpr), Math.round(t * dpr)];
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    Object.assign(canvas.style, { left: r.left + 'px', top: r.top + 'px', width: w + 'px', height: t + 'px' });
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    paint(c, w, t, Math.max(0, now - start));
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
  return () => canvas.remove();
}
/** Feuerwerk für eine 180. */
function fireworks(slot, duration = 10000) {
  const colors = ['#ffd23f', '#ff5a36', '#37e24a', '#3fb8ff', '#ff6fd8', '#ffffff'], sparks = [];
  let next = 0, last = 0;
  return overlay(slot, duration, (c, w, t, now) => {
    const step = Math.min((now - last) / 16.7, 3);
    last = now;
    // Alte Funken verblassen, dadurch ziehen sie eine Spur
    c.globalCompositeOperation = 'destination-out';
    c.fillStyle = 'rgba(0,0,0,.22)';
    c.fillRect(0, 0, w, t);
    c.globalCompositeOperation = 'source-over';
    const size = Math.min(w, t);
    if (now >= next && now < duration - 1400) {
      next = now + 260 + Math.random() * 300;
      const x = w * (.15 + Math.random() * .7), y = t * (.12 + Math.random() * .6), color = colors[Math.random() * colors.length | 0];
      for (let i = 0; i < 70; i++) {
        const angle = Math.random() * Math.PI * 2, speed = size / 110 * Math.sqrt(Math.random());
        sparks.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, life: 45 + Math.random() * 35, color });
      }
    }
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.x += s.vx * step; s.y += s.vy * step; s.vx *= .98; s.vy = s.vy * .98 + .05 * step; s.life -= step;
      if (s.life <= 0) { sparks.splice(i, 1); continue; }
      c.globalAlpha = Math.min(1, s.life / 30);
      c.fillStyle = s.color;
      c.beginPath(); c.arc(s.x, s.y, Math.max(1.6, size / 190), 0, 7); c.fill();
    }
    c.globalAlpha = 1;
    c.font = `800 ${size * .24}px system-ui, sans-serif`;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.lineWidth = size * .025; c.lineJoin = 'round'; c.strokeStyle = '#000'; c.fillStyle = '#ffd23f';
    c.strokeText('180!', w / 2, t / 2); c.fillText('180!', w / 2, t / 2);
  });
}
/** Was eine fertige Aufnahme bei X01 auslöst. Einzeln geworfen und in jeder Reihenfolge ist 5, 20 und 1 ein Frühstück, dreimal die 1 ein Lolli.
    Im Madhouse steht, wer 2 Rest hat und die Doppel 1 braucht. Passt mehreres, steht das Seltenere vorn. */
function cheersOf(turn, out) {
  if (turn.bust) return [];
  const double = out !== 'single', left = turn.start - turn.score;
  return [
    turn.score === 180 && 'feuerwerk',
    double && left === 2 && turn.score > 0 && 'madhouse',
    double && turn.out && (turn.darts.at(-1)?.e === 'D1' || turn.start === 2) && 'madhouse-raus',
    { 'S1,S20,S5': 'fruehstueck', 'S1,S1,S1': 'lolli' }[turn.darts.map(d => d.e).sort().join()],
  ].filter(Boolean);
}
/** Unter welchem Schalter der Verwaltung eine Animation läuft. */
const switchOf = kind => kind.split('-')[0];
/** Feiert auf dem Bildschirm im Vereinsheim, was in den laufenden Spielen neu dazukommt, eins nach dem anderen.
    Was beim ersten Laden, nach einer Unterbrechung oder in einem neu aufgetauchten Spiel schon dasteht, gilt als alt. */
function cheerleader() {
  const seen = new Set(), queue = [];
  let shown = [], last = 0, now = null, timer;
  const stop = () => { clearTimeout(timer); if (now) now.stage.remove(); document.querySelector('.fireworks')?.remove(); now = null; };
  const next = () => {
    stop();
    const it = queue.shift();
    if (!it) return;
    const lasts = it.kind === 'feuerwerk' ? 7000 : 4200, who = [it.name, it.board].filter(Boolean).join(', ');
    const stage = h('div', { class: 'cheer', role: 'status' }, it.kind === 'feuerwerk' && who); // die anderen nennen den Namen selbst
    document.body.append(stage);
    now = { ...it, stage };
    if (it.kind === 'feuerwerk') fireworks(stage, lasts); else TREATS[it.kind](stage, who);
    timer = setTimeout(next, lasts);
  };
  return {
    alive() { last = Date.now(); }, // der Server hat geantwortet
    look(games, effects) {
      const fresh = Date.now() - last < 20000, there = new Set();
      for (const g of games.filter(x => x.mode === 'x01')) {
        const game = new Darts.Game(g.mode, g.config, g.events);
        for (const p of game.players.values()) p.turns.forEach((turn, i) => {
          const kinds = turn !== game.turn ? cheersOf(turn, g.config.out) : [], first = kinds.find(kind => effects[switchOf(kind)]);
          for (const kind of kinds) {
            const key = [g.id, p.id, i, kind].join();
            there.add(key);
            if (i < p.turns.length - 2) seen.add(key); // nachträglich korrigiert, das ist längst vorbei
            if (seen.has(key)) continue; // auch zurückgenommen und noch einmal eingetragen zählt nur einmal
            seen.add(key);
            if (fresh && shown.includes(g.id) && kind === first) queue.push({ key, kind, game: g.id, name: nameOf(p.id), board: g.board_name || (g.board ? `Scheibe ${g.board}` : '') });
          }
        });
      }
      shown = games.map(g => g.id);
      const wrong = it => shown.includes(it.game) && !there.has(it.key); // war ein Tippfehler
      for (let i = queue.length - 1; i >= 0; i--) if (wrong(queue[i])) queue.splice(i, 1);
      if (!now || wrong(now)) next();
    },
    stop() { queue.length = 0; stop(); },
  };
}
/** Vier Sekunden für 5, 20 und 1: Der Teller kommt, je Dart fällt etwas darauf. */
function breakfast(slot, name) {
  const oval = (c, x, y, rx, ry, color) => { c.fillStyle = color; c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, 7); c.fill(); };
  // Alle Teile sind in Tellergrößen gezeichnet: 1 ist der Radius des Tellers
  const egg = c => {
    c.fillStyle = '#fffdf6'; c.strokeStyle = '#d9d2c0'; c.lineWidth = .025;
    c.beginPath();
    for (let i = 0; i <= 60; i++) { const a = i / 60 * Math.PI * 2, r = .37 + .045 * Math.sin(3 * a + 1) + .025 * Math.sin(5 * a); c.lineTo(Math.cos(a) * r, Math.sin(a) * r * .92); }
    c.closePath(); c.fill(); c.stroke();
    oval(c, .02, 0, .16, .155, '#f59a12'); oval(c, .01, -.012, .135, .13, '#ffb92e'); oval(c, -.045, -.06, .04, .028, '#fff1c4');
  };
  const bacon = c => {
    for (const x of [-.13, .13]) for (const [dx, width, color] of [[0, .2, '#8f2a1c'], [0, .16, '#c8452f'], [-.035, .035, '#f7c9a8'], [.045, .025, '#f7c9a8']]) {
      c.strokeStyle = color; c.lineWidth = width; c.lineCap = 'butt';
      c.beginPath();
      for (let i = 0; i <= 30; i++) c.lineTo(x + dx + Math.sin(i / 30 * Math.PI * 4) * .035, -.42 + i / 30 * .84);
      c.stroke();
    }
  };
  const roll = c => {
    oval(c, 0, .02, .43, .235, '#a8621f'); oval(c, 0, -.01, .41, .21, '#dd9a45'); oval(c, -.02, -.05, .33, .13, '#ebb265');
    c.strokeStyle = '#a8621f'; c.lineWidth = .035; c.lineCap = 'round';
    c.beginPath(); c.moveTo(-.29, -.03); c.quadraticCurveTo(0, -.1, .29, -.03); c.stroke();
  };
  const parts = [[egg, -.36, -.24, 0], [bacon, .42, -.14, .22], [roll, -.02, .5, -.06]], calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  return overlay(slot, 4200, (c, w, t, now) => {
    const at = calm ? 3000 : now, size = Math.min(w, t), plate = size * .33, slide = 1 - (1 - Math.min(at / 450, 1)) ** 3;
    c.clearRect(0, 0, w, t);
    c.globalAlpha = Math.min(1, (4200 - now) / 400);
    c.save();
    c.translate(w / 2, t * .6 + (1 - slide) * t); c.scale(plate, plate);
    oval(c, .02, .07, 1.02, 1.02, 'rgba(0,0,0,.35)'); oval(c, 0, 0, 1, 1, '#eef5fa'); oval(c, 0, 0, .95, .95, '#3f86b8'); oval(c, 0, 0, .9, .9, '#dcebf5'); oval(c, 0, 0, .74, .74, '#c6dcea');
    parts.forEach(([paint, x, y, turn], i) => {
      const fall = (at - 550 - i * 450) / 300;
      if (fall <= 0) return;
      const down = Math.min(fall, 1) ** 2, squash = fall > 1 && fall < 1.7 ? Math.sin((fall - 1) / .7 * Math.PI) * .14 : 0;
      c.save();
      c.translate(x, y - (1 - down) * 2.6); c.rotate(turn + (1 - down) * .8); c.scale(1 + squash, 1 - squash);
      paint(c);
      c.restore();
    });
    c.restore();
    treatText(c, w, t, at, treatFor('Frühstück!', name));
    c.globalAlpha = 1;
  });
}
/** Überschrift über Frühstück und Lolli, darunter für wen: Text, Höhe der Zeile, Schriftgröße, Farbe. */
const treatFor = (title, name) => [[title, .1, .15, '#ffd23f'], [`für ${name}`, .215, .075, '#ffffff']];
function treatText(c, w, t, at, lines) {
  const size = Math.min(w, t), pop = Math.min(at / 350, 1);
  c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round'; c.strokeStyle = '#000';
  for (const [text, y, height, color] of lines) {
    c.font = `800 ${size * height * pop}px system-ui, sans-serif`;
    c.lineWidth = size * height * .14; c.fillStyle = color;
    c.strokeText(text, w / 2, t * y, w * .94); c.fillText(text, w / 2, t * y, w * .94);
  }
}
/** Vier Sekunden für dreimal die 1: Ein Lolli dreht sich herein, je Dart kommt eine Farbe dazu, dann die Schleife. */
function lolly(slot, name) {
  const disc = (c, r, color) => { c.fillStyle = color; c.beginPath(); c.arc(0, 0, r, 0, 7); c.fill(); };
  const colors = ['#ff3d78', '#ffc021', '#25b6f0'], calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Gezeichnet in Lolligrößen: 1 ist der Radius
  const stripe = (c, from) => {
    c.beginPath();
    for (let i = 0; i <= 40; i++) { const r = i / 40 * 1.02, a = from + r * 3.4; c.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
    for (let i = 40; i >= 0; i--) { const r = i / 40 * 1.02, a = from + .72 + r * 3.4; c.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
    c.fill();
  };
  return overlay(slot, 4200, (c, w, t, now) => {
    const at = calm ? 3200 : now, size = Math.min(w, t), slide = 1 - (1 - Math.min(at / 600, 1)) ** 3;
    const count = Math.max(0, Math.min(3, Math.floor((at - 550) / 400) + 1)), step = ((at - 550) % 400) / 400;
    const sway = at > 1900 ? Math.sin((at - 1900) / 170) * .13 * Math.exp((1900 - at) / 1300) : 0;
    const pop = count && at < 1750 ? 1 + Math.sin(Math.min(step * 2, 1) * Math.PI) * .07 : 1;
    c.clearRect(0, 0, w, t);
    c.globalAlpha = Math.min(1, (4200 - now) / 400);
    c.fillStyle = 'rgba(0,0,0,.45)';
    c.fillRect(0, 0, w, t);
    c.save();
    c.translate(w / 2, t * .99 + (1 - slide) * t); c.rotate(sway); c.scale(size * .226, size * .226);
    c.lineCap = 'round';
    for (const [x, width, color] of [[0, .153, '#b9c2c8'], [-.006, .106, '#ffffff']]) {
      c.strokeStyle = color; c.lineWidth = width;
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x, -1.47); c.stroke();
    }
    c.translate(0, -1.97); c.scale(pop, pop);
    c.save();
    c.rotate((1 - slide) * -9 + at / 2600);
    disc(c, 1.04, '#a81848'); disc(c, 1, '#ffffff');
    c.beginPath(); c.arc(0, 0, 1, 0, 7); c.clip();
    for (let i = 0; i < count; i++) { c.fillStyle = colors[i]; stripe(c, i * Math.PI / 3); stripe(c, i * Math.PI / 3 + Math.PI); }
    c.restore();
    c.strokeStyle = 'rgba(255,255,255,.75)'; c.lineWidth = .094;
    c.beginPath(); c.arc(0, 0, .78, 3.5, 4.35); c.stroke();
    if (count === 3) {
      c.translate(0, 1.08);
      c.fillStyle = '#e8401c';
      for (const d of [-1, 1]) { c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(d * .235, -.28, d * .46, -.153); c.quadraticCurveTo(d * .365, 0, d * .46, .165); c.quadraticCurveTo(d * .235, .26, 0, 0); c.fill(); }
      disc(c, .088, '#a82a10');
    }
    c.restore();
    treatText(c, w, t, at, treatFor('Trost-Lolli!', name));
    c.globalAlpha = 1;
  });
}
/** Das Madhouse: Farbe und Ecken je Fläche, Fuß der Tür bei 0,0. */
const MADHOUSE = [
  ['#4d2d73', [60, -300, 66, -430, 172, -440, 165, -300]], ['#e8401c', [42, -424, 128, -560, 196, -438]],
  ['#6d42a0', [-150, 0, -172, -272, 158, -300, 150, 0]], ['#c43414', [-215, -262, -50, -425, 198, -292]],
  ['#e8401c', [-190, -272, -50, -412, 170, -298]], ['#4d2d73', [-135, -330, -140, -412, -100, -416, -98, -368]],
  ['#2a1640', [-52, 0, -52, -130, 48, -138, 52, 0]], ['#ffd23f', [-42, 0, -42, -121, 39, -127, 42, 0]],
  ['#4d2d73', [-190, 0, 190, 0, 205, 18, -205, 18]],
];
const MADHOUSE_WINDOWS = [[118, -372, 40, 50, .08], [-92, -200, 62, 66, -.1], [88, -206, 66, 62, .09]];
/** Kleines Haus neben dem Namen, solange jemand 2 Rest hat. */
const houseSign = () => Board.svg('svg', { class: 'haus', viewBox: '-215 -565 430 590', role: 'img', 'aria-label': 'Im Madhouse' },
  ...MADHOUSE.map(([fill, points]) => Board.svg('polygon', { fill, points: points.join(' ') })),
  ...MADHOUSE_WINDOWS.map(([x, y, w, t]) => Board.svg('rect', { fill: '#ffd23f', x: x - w / 2, y: y - t / 2, width: w, height: t })));
const inMadhouse = (game, p, effects) => !!(effects && effects.madhouse) && game.mode === 'x01' && !game.over && game.config.out !== 'single' && p.left === 2;
/** Vier Sekunden fürs Madhouse. Hinein: Das Haus wackelt, die Tür fällt zu. "out": Sie springt auf, der Name fliegt mit Konfetti heraus. */
function madhouse(slot, name, out) {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches, spin = [];
  const area = (c, color, points) => { c.fillStyle = color; c.beginPath(); for (let i = 0; i < points.length; i += 2) c.lineTo(points[i], points[i + 1]); c.closePath(); c.fill(); };
  const dot = (c, x, y, r, color) => { c.fillStyle = color; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); };
  if (out) for (let i = 0; i < 70; i++) spin.push({ angle: -Math.PI * (.08 + .84 * Math.random()), speed: .35 + Math.random() * .64, size: 9 + Math.random() * 9, color: ['#ff3d78', '#ffc021', '#25b6f0', '#37e24a', '#ffffff'][i % 5] });
  return overlay(slot, 4200, (c, w, t, now) => {
    const at = calm ? (out ? 2100 : 3000) : now, unit = Math.min(w, t) / 752, slide = 1 - (1 - Math.min(at / 550, 1)) ** 3;
    // Wie weit die Tür offen steht und wie schief das Haus gerade wackelt
    const door = out ? Math.max(0, Math.min((at - 900) / 180, 1)) : at < 700 ? 1 : Math.max(0, Math.min(1, 1 - (at - 1500) / 160));
    const sway = out ? (at > 400 && at < 900 ? Math.sin(at / 22) * .02 : 0) : at > 1600 ? Math.sin((at - 1600) / 75) * .055 * Math.exp((1600 - at) / 700) : Math.sin(at / 130) * .02;
    const lit = i => (out ? at > 900 || i === 1 : at > 1650 ? Math.sin(at / (150 + i * 47) + i * 2) > -.35 : i === 1);
    c.clearRect(0, 0, w, t);
    c.globalAlpha = Math.min(1, (4200 - now) / 400);
    c.fillStyle = 'rgba(0,0,0,.6)';
    c.fillRect(0, 0, w, t);
    c.save();
    c.translate(w / 2, t * .96 + (1 - slide) * t); c.rotate(sway); c.scale(unit * .9, unit * .9);
    for (const [color, points] of MADHOUSE) area(c, color, points);
    MADHOUSE_WINDOWS.forEach(([x, y, width, height, turn], i) => {
      c.save();
      c.translate(x, y); c.rotate(turn);
      c.fillStyle = '#2a1640'; c.fillRect(-width / 2 - 6, -height / 2 - 6, width + 12, height + 12);
      c.fillStyle = lit(i) ? '#ffd23f' : '#3b2a4d'; c.fillRect(-width / 2, -height / 2, width, height);
      c.fillStyle = '#2a1640'; c.fillRect(-3, -height / 2, 6, height); c.fillRect(-width / 2, -3, width, 6);
      c.restore();
    });
    dot(c, -32, -325, 25, '#ffd23f'); dot(c, -26, -325, 9, '#2a1640');
    const wide = 1 - door * .82;
    area(c, '#e8401c', [-42, 0, -42, -121, -42 + 81 * wide, -127 - door * 14, -42 + 84 * wide, door * 14]);
    if (door < .6) dot(c, -42 + 68 * wide, -60, 6, '#ffd23f');
    c.restore();
    const since = at - 950;
    if (out && since > 0) {
      for (const p of spin) {
        c.save();
        c.translate(w / 2 + Math.cos(p.angle) * p.speed * since * .9 * unit, t * .96 + (-83 + Math.sin(p.angle) * p.speed * since * 1.25 + since * since * .00042) * unit);
        c.rotate(since / 160 + p.speed * 9);
        c.fillStyle = p.color; c.fillRect(-p.size / 2 * unit, -p.size / 3 * unit, p.size * unit, p.size * .66 * unit);
        c.restore();
      }
      const fly = 1 - (1 - Math.min(since / 650, 1)) ** 3;
      c.save();
      c.translate(w / 2, t * .96 - (75 + 263 * fly) * unit); c.rotate((1 - fly) * -6);
      c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round';
      c.font = `800 ${(20 + 100 * fly) * unit}px system-ui, sans-serif`;
      c.strokeStyle = '#000'; c.lineWidth = (2 + 16 * fly) * unit; c.fillStyle = '#ffffff';
      c.strokeText(name, 0, 0, w * .94); c.fillText(name, 0, 0, w * .94);
      c.restore();
    }
    treatText(c, w, t, at, out ? [['Raus aus dem', .075, .085, '#ffffff'], ['Madhouse!', .175, .135, '#ffd23f']]
      : [['Willkommen im', .06, .075, '#ffffff'], ['Madhouse!', .15, .125, '#ffd23f'], [name, .25, .075, '#ffffff']]);
    c.globalAlpha = 1;
  });
}
const TREATS = { fruehstueck: breakfast, lolli: lolly, madhouse, 'madhouse-raus': (slot, name) => madhouse(slot, name, true) };

// ---------- Aufnahme korrigieren ----------

/** Aufnahme "turn" ändern. Zeigt vorher, was sich dadurch am Spiel ändert. save(neuer Stand) speichert. */
function correctDialog(g, turn, save) {
  const list = new Darts.Game(g.mode, g.config, g.events).players.get(turn.p).turns, nr = turn.nr, old = list[nr], x01 = g.mode === 'x01';
  const before = new Darts.Game(g.mode, g.config, g.events), same = (a, b) => [...a].sort().join() === [...b].sort().join();
  let how = old.sum !== undefined ? 'sum' : 'darts', sum = old.sum === undefined ? '' : String(old.sum), count = old.out ? old.used : 0, next = null;
  const darts = [0, 1, 2].map(i => { const d = old.darts[i]; return d ? { ring: d.e === 'M' ? 'M' : d.e[0], n: d.e === 'M' ? 20 : +d.e.slice(1) } : { ring: how === 'sum' ? 'S' : '', n: 20 }; });
  const box = h('div', { class: 'stack' }), info = h('div', { class: 'quiet', role: 'status' });
  const ok = button('Korrektur speichern', attempt(async () => { ok.disabled = true; try { await save(next); el.close(); toast('Aufnahme korrigiert'); } finally { ok.disabled = false; } }), 'primary');
  const wanted = () => {
    if (how === 'darts') {
      const used = darts.filter(d => d.ring);
      if (!used.length) return 'Bitte mindestens einen Dart angeben.';
      if (used.some(d => d.ring === 'T' && d.n === 25)) return 'Bull gibt es nur einfach oder doppelt.';
      return used.map(d => (d.ring === 'M' ? 'M' : d.ring + d.n));
    }
    if (!/^\d{1,3}$/.test(sum) || !Darts.possibleTotal(+sum)) return 'Bitte eine Summe eingeben, die mit drei Darts möglich ist.';
    return ['=' + +sum + (+sum === old.start && count ? '/' + count : '')];
  };
  const check = () => {
    const list = wanted();
    next = null;
    ok.disabled = true;
    if (!Array.isArray(list)) { info.replaceChildren(h('p', {}, list)); return; }
    const res = Darts.correct(g.mode, g.config, g.events, turn.p, nr, list), now = res.game, t = now.players.get(turn.p).turns[nr];
    const names = ids => sideName(now, ids[0]);
    const lines = [`Vorher ${turnText(old)}, danach ${turnText(t)}.`];
    if (res.events.join() === g.events.join() && res.events.length === g.events.length) lines[0] = 'Noch nichts geändert.'; else next = res;
    if (next) {
      if (x01) lines.push(`Rest danach ${old.start - t.score}.`);
      if (now.over && now.winners.length && !(before.over && same(now.winners, before.winners))) lines.push(`Damit gewinnt ${names(now.winners)}.`);
      else if (before.over && !now.over) lines.push('Das Spiel ist dann nicht mehr entschieden und steht wieder unter den laufenden.');
      else if (before.over) lines.push('Der Sieger bleibt gleich.');
      if (res.dropped) lines.push(`${res.dropped === 1 ? 'Eine spätere Aufnahme fällt' : res.dropped + ' spätere Aufnahmen fallen'} weg, weil sie nicht mehr zum Spiel passen.`);
      if (res.filled) lines.push(`Bei ${res.filled === 1 ? 'einer späteren Aufnahme' : res.filled + ' späteren Aufnahmen'} zählen fehlende Darts als daneben.`);
      if (g.tournament && g.status === 'done' && !(now.over && same(now.winners, before.winners))) { next = null; lines.push('In einem beendeten Turnierspiel darf sich der Sieger nicht ändern.'); }
    }
    ok.disabled = !next;
    info.replaceChildren(...lines.map(x => h('p', {}, x)));
  };
  const finishes = () => how === 'sum' && x01 && +sum === old.start && Darts.canFinish(old.start, g.config.out, 3);
  const draw = () => {
    const with_ = h('div'), howMany = () => {
      const can = finishes() ? [1, 2, 3].filter(n => Darts.canFinish(old.start, g.config.out, n)) : [];
      if (can.length && !can.includes(count)) count = can.at(-1);
      with_.replaceChildren(...(can.length ? [select('Ausgemacht mit', can.map(n => [n, n === 1 ? '1 Dart' : n + ' Darts']), count, v => { count = +v; check(); })] : []));
    };
    const input = h('input', { name: 'sum', type: 'text', inputmode: 'numeric', maxlength: 3, value: sum, autocomplete: 'off', oninput: () => { sum = input.value.trim(); howMany(); check(); } });
    box.replaceChildren(...(how === 'sum' ? [h('label', { class: 'field' }, h('span', {}, 'Punkte der Aufnahme'), input), with_]
      : darts.map((d, i) => {
        const field = select('Feld', [...Array.from({ length: 20 }, (_, k) => [20 - k, 20 - k]), [25, 'Bull (25)']], d.n, v => { d.n = +v; check(); });
        const hide = () => { field.hidden = !d.ring || d.ring === 'M'; };
        hide();
        return h('div', { class: 'fix-dart' }, select(`${i + 1}. Dart`, [['S', 'Einfach'], ['D', 'Doppel'], ['T', 'Triple'], ['M', 'Daneben'], ['', 'Nicht geworfen']], d.ring, v => { d.ring = v; hide(); check(); }), field);
      })));
    howMany();
    check();
  };
  const el = dialog(`${nameOf(turn.p)}, Aufnahme ${nr + 1}`, h('div', { class: 'stack' }, x01 && choice('Eingabe', [['darts', 'Einzelne Darts'], ['sum', 'Summe']], how, v => { how = v; draw(); }), box, info,
    h('div', { class: 'actions' }, button('Abbrechen', () => el.close()), ok)));
  draw();
}

// ---------- Auswertung eines Spiels ----------

async function viewReport(id) {
  page('#verlauf', '', loading());
  let g;
  try { g = await api('GET', 'games/' + id); await meet(crewOf(g)); } catch (e) { if (user) { toast(e.message, true); go('#verlauf'); } return; }
  if (location.hash !== '#auswertung/' + id) return;
  const game = Stats.load(g), all = [...game.players.values()].filter(p => p.turns.length);
  const ranked = [...game.ranking(), ...all.filter(p => !p.active)], slot = p => [...game.players.keys()].indexOf(p.id) + 1;
  const head = game.over ? (game.players.size === 1 ? 'Geschafft' : outcome(g, game.winners)) : g.status === 'aborted' ? 'Abgebrochen' : 'Läuft noch';
  const course = p => {
    let v = { x01: g.config.start, fox: p.fox ? 0 : -g.config.lead, clock: 1 }[g.mode] || 0;
    const points = [[0, v]];
    if (g.mode === 'clock' || g.mode === 'fox') return null;
    game.sideTurns(p).forEach((t, i) => { v += g.mode === 'x01' ? -t.score : t.score; points.push([i + 1, v]); });
    return points;
  };
  const lines = (g.config.teams ? game.sides() : all).slice(0, 8).map(p => ({ name: sideName(g, p.id), slot: slot(p), points: course(p) })).filter(l => l.points && l.slot <= 8);
  const most = Math.max(0, ...all.map(p => p.turns.length));
  const own = p => Stats.add(Stats.blank(), game, p.id);
  const heatBox = h('div');
  const showHits = pid => { const p = all.find(x => x.id === +pid); heatBox.replaceChildren(p ? hitMap(own(p).hits) : ''); };
  if (all.length) showHits(all[0].id);
  const rows = all.length ? Stats.facts(g.mode, own(all[0])).map((r, i) => r[0]).filter(k => !k.startsWith('Schnellste')) : [];
  const keyTable = () => table(['', ...all.map(p => nameOf(p.id))], rows.map(k => [k, ...all.map(p => (Stats.facts(g.mode, own(p)).find(r => r[0] === k) || ['', '–'])[1])]));
  const courseTitle = g.mode === 'x01' ? 'Rest nach jeder Aufnahme' : 'Punkte nach jeder Aufnahme', xText = v => (v ? `Aufnahme ${v}` : 'Start');
  const correct = (p, nr) => correctDialog(g, { p, nr }, async res => {
    await api('PUT', `games/${id}/correct`, { rev: g.rev, events: res.events, status: g.status === 'aborted' ? 'aborted' : res.game.over ? 'done' : 'open', result: res.game.result() });
    const top = window.scrollY;
    await viewReport(id);
    window.scrollTo(0, top);
  });
  const printReport = () => printSheet(sheet('Spielbericht', head, `${gameTitle(g)} vom ${dateOf(g.started)}`,
    h('ol', { class: 'result' }, ranked.map((p, i) => h('li', {}, h('span', {}, p.active && ranked.length > 1 && !(game.winners.length > 1 && game.winners.includes(p.id)) && `${i + 1}. `, sideName(g, p.id), !p.active && ' (rausgenommen)'), h('b', {}, game.summary(p))))),
    lines.length > 0 && most > 0 && h('section', {}, h('h2', {}, courseTitle), lineChart(lines, { xText, label: 'Spielverlauf', print: 680 })),
    h('section', { class: all.length > 5 ? 'many' : '' }, h('h2', {}, 'Kennzahlen'), keyTable())), `Spielbericht ${gameKind(g)} ${dayOf(g.started)}`);
  page('#verlauf', head, h('p', { class: 'quiet' }, `${gameTitle(g)} vom ${dateOf(g.started)}`),
    h('div', { class: 'actions left' },
      (g.status === 'open' || g.status === 'aborted' && g.mine) && button(g.writes || g.status === 'aborted' ? 'Weiterspielen' : 'Zuschauen', attempt(async () => {
        if (g.status === 'aborted') await api('PUT', 'games/' + id, { rev: g.rev, events: g.events, status: 'open', result: game.result() });
        go('#spiel/' + id);
      }), 'primary'),
      g.tournament && button('Zum Turnier', () => go('#turnier/' + g.tournament)),
      g.status !== 'open' && all.length > 0 && button('Drucken', attempt(printReport)),
      g.deletable && button('Spiel löschen', () => askDelete(g))),
    h('ol', { class: 'ranking' }, ranked.map((p, i) => h('li', { class: game.winners.includes(p.id) ? 'won' : '' }, h('span', {}, game.playOn && p.active && `${i + 1}. `, game.members(p.id).map(picturesOf), sideName(g, p.id), !p.active && h('small', {}, 'rausgenommen')), h('b', {}, game.summary(p))))),
    lines.length > 0 && most > 0 && h('section', {}, h('h2', {}, courseTitle),
      lineChart(lines, { xText, label: 'Spielverlauf, die Zahlen stehen unten in der Tabelle' })),
    all.length > 0 && h('section', {}, h('h2', {}, 'Kennzahlen'), keyTable()),
    all.length > 0 && h('section', {}, h('div', { class: 'row' }, h('h2', {}, 'Trefferbild'), all.length > 1 && select('Spieler', all.map(p => [p.id, nameOf(p.id)]), all[0].id, showHits)), heatBox),
    all.length > 0 && h('section', {}, h('h2', {}, 'Alle Aufnahmen'), can('correct') && h('p', { class: 'quiet' }, 'Zum Korrigieren auf eine Aufnahme tippen.'), table(['Aufnahme', ...all.map(p => nameOf(p.id))],
      Array.from({ length: most }, (_, i) => [i + 1, ...all.map(p => { const t = p.turns[i]; return t ? h(can('correct') && t !== game.turn ? 'button' : 'span', can('correct') && t !== game.turn ? { type: 'button', class: 'fix', title: 'Korrigieren', onclick: () => correct(p.id, i) } : {}, turnText(t), (g.mode === 'x01' && t.sum === undefined || g.mode === 'cricket' || g.mode === 'shanghai') && h('small', {}, ` = ${t.score}`)) : ''; })]))));
}

// ---------- Verlauf ----------

async function viewHistory() {
  const list = h('ul', { class: 'games' }), more = button('Ältere Spiele zeigen', attempt(() => load()), 'wide', { hidden: true });
  page('#verlauf', 'Verlauf', list, more);
  let before = '';
  async function load() {
    const res = await api('GET', 'games' + (before && '?before=' + before));
    for (const g of res.done) {
      list.append(h('li', {}, h('a', { href: '#auswertung/' + g.id }, h('time', {}, dateOf(g.started)), h('strong', {}, gameTitle(g)),
        h('span', {}, g.status === 'aborted' ? 'Abgebrochen' : g.result.rows.length < 2 ? g.result.rows.map(r => nameOf(r.p)).join() : outcome(g, g.result.winners)),
        h('small', {}, g.result.rows.map(r => `${sideName(g, r.p)}: ${r.v}`).join(', ')))));
      before = g.id;
    }
    more.hidden = !res.more;
    if (!list.children.length) list.replaceWith(h('div', { class: 'blank' }, h('p', {}, 'Hier stehen alle beendeten Spiele. Noch gibt es keins.'), can('games') && button('Neues Spiel', () => go('#'), 'primary')));
  }
  await attempt(load)();
}

// ---------- Turniere ----------

const KINDS = { ko: 'K.-o.', league: 'Jeder gegen jeden' };
const BOARDS = [1, 2, 3, 4, 5, 6, 7, 8].map(n => [n, n]);
const legsText = n => (n === 1 ? 'ein Leg pro Spiel' : `${n} Gewinnlegs`);
/** Teilnehmer im Turnierplan: ein Spieler oder im Doppel beide Partner. */
const cupName = (t, id) => Tournament.team(t, id).map(nameOf).join(' & ');
const wins = t => (t.doubles ? 'gewinnen' : 'gewinnt');
const winnerText = (t, p) => (p.winners.length > 1 ? `Geteilter Sieg: ${p.winners.map(id => cupName(t, id)).join(', ')}` : `${cupName(t, p.winners[0])} ${wins(t)}`);
function tournamentCard([t, p]) {
  const played = p.matches.filter(m => m.winner && !m.bye).length, all = p.matches.filter(m => !m.bye).length;
  return h('a', { href: p.done ? '#turnier/' + t.id : cupHref(t.id) }, h('strong', {}, t.name), h('span', {}, `${KINDS[t.kind]}, ${gameKind(t)}, ${t.doubles ? `${t.players.length / 2} Teams` : `${t.players.length} Spieler`}`),
    h('em', {}, p.done ? winnerText(t, p) : `${played} von ${all} gespielt${!t.mine && !user.tablet && mayEnterCup(t) ? ', du darfst eintragen' : ''}`));
}
/** Name einer Scheibe: der des verknüpften Wandtablets, sonst die Nummer. */
const boardName = (t, nr) => (t.tablets[nr - 1] || {}).name || `Scheibe ${nr}`;
/** Nummer der Scheibe, mit der dieses Wandtablet im Turnier verknüpft ist, sonst 0. */
const ownBoard = t => t.tablets.findIndex(x => x && x.id === user.id) + 1;
/** Darf ich diese Paarung starten und eintragen? */
const takesPart = (t, team) => !user.viewer && !user.tablet && t.writers === 'players' && !!team && Tournament.team(t, team).includes(user.player);
const enters = (t, m) => t.writes || takesPart(t, m.a) || takesPart(t, m.b);
const mayEnterCup = t => t.writes || !user.viewer && t.writers === 'players' && t.players.includes(user.player);
/** Ein Wandtablet zeigt die Paarung an seiner Scheibe (ohne Verknüpfung landet es dort im Plan), alle anderen den ganzen Plan. */
const cupHref = id => (user.tablet ? '#scheibe/' : '#turnier/') + id;
/** Was an einer Scheibe läuft oder als Nächstes kommt. Mit nur einer Scheibe ist es das laufende oder nächste Spiel. */
const matchAt = (p, nr) => (p.boards.length ? (p.boards.find(b => b.nr === nr) || {}).match : p.running[0] || p.ready.find(m => m.games.length) || p.ready[0]) || null;
async function startMatch(t, m, board = m.board) {
  const config = { ...t.config, players: Tournament.throwing(t, m) };
  if (config.random) config.numbers = Darts.randomCricket();
  await startGame({ mode: t.mode, config, tournament: t.id, match: m.key, ...(t.boards > 1 ? { board } : {}) }, id => go('#spiel/' + id));
}

async function viewTournaments() {
  const body = h('div', { class: 'running' }, loading());
  page('#turniere', 'Turniere', can('tournaments') && h('div', { class: 'actions left' }, button('Neues Turnier', () => go('#turnier-neu'), 'primary')), body);
  await attempt(async () => {
    const { tournaments } = await api('GET', 'tournaments');
    body.replaceChildren(...(tournaments.length ? tournaments.map(t => tournamentCard([t, Tournament.plan(t)]))
      : [h('p', { class: 'quiet' }, !can('tournaments') ? 'Noch kein Turnier.' : 'Noch kein Turnier. Leg eins an, der Turnierplan entsteht von selbst.')]));
  })();
}

/** Auswahl, welches Wandtablet an welcher Scheibe hängt. Vorschlag: die Nummern aus der Verwaltung, dann die übrigen der Reihe nach,
    ohne Tablets, die schon in einem anderen laufenden Turnier stecken. */
function tabletLinks(count, cup = null) {
  const el = h('div', { class: 'links' });
  let tablets = [], away = new Map(), picked = cup ? cup.tablets.map(x => (x ? x.id : null)) : [];
  const draw = n => {
    count = n;
    el.replaceChildren(...(tablets.length ? Array.from({ length: n }, (_, i) => select(`Scheibe ${i + 1}`,
      [['', 'Kein Tablet'], ...tablets.map(t => [t.id, t.name + (away.has(t.id) ? ` (in „${away.get(t.id)}“)` : '')])], picked[i] ?? '', v => {
        const id = +v || null, other = id ? picked.indexOf(id) : -1;
        if (other >= 0) picked[other] = picked[i] ?? null; // schon an einer anderen Scheibe: tauschen
        picked[i] = id;
        draw(count);
      })) : []));
  };
  (async () => {
    const [list, { tournaments }] = await Promise.all([loadTablets(), api('GET', 'tournaments')]);
    for (const t of tournaments) {
      if (cup && t.id === cup.id || t.created < Date.now() / 1000 - 12 * 3600 || Tournament.plan(t).done) continue;
      for (const x of t.tablets) if (x) away.set(x.id, t.name);
    }
    tablets = list;
    const free = list.filter(t => !away.has(t.id) && !picked.includes(t.id));
    for (let i = picked.length; i < BOARDS.length; i++) picked[i] = (free.find(t => t.board === i + 1) || {}).id || null;
    const rest = free.filter(t => !picked.includes(t.id));
    for (let i = cup ? cup.tablets.length : 0; i < BOARDS.length; i++) if (!picked[i] && rest.length) picked[i] = rest.shift().id;
    draw(count);
  })().catch(() => {});
  return { el, draw, value: () => Array.from({ length: count }, (_, i) => picked[i] ?? null) };
}
function viewTournamentSetup() {
  const c = { kind: 'ko', doubles: false, game: '501', in: 'single', out: 'double', legs: 2, boards: 1, third: true, ...store.get('config-cup', {}) };
  let ids = store.get('lineup', []).filter(id => players.some(p => p.id === id));
  const options = h('div', { class: 'options' }), note = h('p', { class: 'quiet' });
  const name = h('input', { id: 'cup-name', maxlength: 60, value: `Turnier ${new Date().toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })}` });
  const links = tabletLinks(c.boards), writers = writersPicker();
  function drawOptions() {
    options.replaceChildren(...[h('div', { class: 'field' }, h('label', { for: 'cup-name' }, 'Name'), name),
      choice('Turnierart', Object.entries(KINDS), c.kind, v => { c.kind = v; drawOptions(); }),
      choice('Gespielt wird im', [[false, 'Einzel'], [true, 'Doppel']], c.doubles, v => { c.doubles = v; drawOptions(); crew.render(); }),
      choice('Spiel', [['301', '301'], ['501', '501'], ['701', '701'], ['1001', '1001'], ['cricket', 'Cricket'], ['zufall', 'Zufalls-Cricket']], c.game, v => { c.game = v; drawOptions(); }),
      +c.game && choice('Ausmachen', [['double', 'Doppel'], ['master', 'Doppel oder Triple'], ['single', 'Beliebig']], c.out, v => { c.out = v; }),
      +c.game && choice('Anfangen', [['single', 'Beliebig'], ['double', 'Mit Doppel']], c.in, v => { c.in = v; }),
      choice('Gewinnlegs pro Spiel', [1, 2, 3, 4, 5].map(n => [n, n]), c.legs, v => { c.legs = v; }),
      choice('Scheiben', BOARDS, c.boards, v => { c.boards = v; links.draw(v); }), links.el,
      c.kind === 'ko' && choice('Spiel um Platz 3', [[true, 'Ja'], [false, 'Nein']], c.third, v => { c.third = v; }), writers.el].filter(Boolean));
    explain();
  }
  function explain() {
    const n = c.doubles ? ids.length / 2 : ids.length, pairs = 'Je zwei untereinander sind ein Team. ';
    if (c.doubles && ids.length % 2) { note.textContent = `${pairs}Für ${nameOf(ids.at(-1))} fehlt noch ein Partner.`; return; }
    if (n < 2) { note.textContent = c.doubles ? `${pairs}Mindestens vier Spieler auswählen.` : 'Mindestens zwei Spieler auswählen.'; return; }
    note.textContent = (c.doubles ? pairs : '') + schedule(n);
  }
  function schedule(n) {
    if (c.kind === 'league') return `${n * (n - 1) / 2} Spiele, ${c.doubles ? 'jedes Team trifft einmal auf jedes' : 'jeder trifft einmal auf jeden'}.`;
    let size = 2;
    while (size < n) size *= 2;
    if (size === n) return 'Wer oben steht, trifft erst spät auf die anderen Vorderen.';
    return size - n === 1 ? `${c.doubles ? 'Team 1' : nameOf(ids[0])} hat in der ersten Runde ein Freilos.` : `Die ersten ${size - n} ${c.doubles ? 'Teams' : 'der Liste'} haben in der ersten Runde ein Freilos.`;
  }
  const crew = lineup(() => ids, { add: id => { ids = [...ids, id]; explain(); }, remove: id => { ids = ids.filter(x => x !== id); explain(); }, order: next => { ids = next; explain(); } },
  id => (c.doubles ? `Team ${Math.floor(ids.indexOf(id) / 2) + 1}` : ''));
  const begin = attempt(async () => {
    const mode = +c.game ? 'x01' : 'cricket';
    const config = mode === 'x01' ? { start: +c.game, in: c.in, out: c.out } : { random: c.game === 'zufall', numbers: Darts.CRICKET };
    const { id } = await api('POST', 'tournaments', { name: name.value, kind: c.kind, mode, config, legs: c.legs, boards: c.boards, tablets: links.value(), writers: writers.value(), third: c.third, doubles: c.doubles, players: ids });
    store.set('config-cup', c);
    store.set('lineup', ids);
    go('#turnier/' + id);
  });
  drawOptions();
  page('#turniere', 'Neues Turnier', h('div', { class: 'setup' }, h('section', {}, options),
    h('section', {}, h('div', { class: 'row' }, h('h2', {}, 'Teilnehmer'), button('Auslosen', () => {
      for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
      crew.render();
      explain();
    }, 'small')), note, crew.el)), h('div', { class: 'sticky' }, button('Turnier starten', begin, 'primary wide')));
}

const cupText = t => `${KINDS[t.kind]}${t.doubles ? ' im Doppel' : ''}, ${gameKind(t)}, ${legsText(t.legs)}${t.boards > 1 ? `, ${t.boards} Scheiben` : ''}`;
const champion = (t, p) => p.winners.length > 0 && h('div', { class: 'champion' }, h('strong', {}, winnerText(t, p)), t.kind === 'ko' && h('span', {}, p.places.slice(1).map(([n, x]) => `${n}. ${cupName(t, x)}`).join(', ')));
const matchClass = m => 'match' + (m.open && !m.winner ? ' live' : '');
function matchSides(t, m) {
  return [t.boards > 1 && m.board && m.open && h('span', { class: 'at' }, boardName(t, m.board)), ...[m.a, m.b].map((p, i) =>
    h('span', { class: 'side' + (m.winner && m.winner === p ? ' won' : '') }, h('span', {}, p ? cupName(t, p) : m.bye ? 'Freilos' : 'Noch offen'),
      h('b', {}, m.bye || !p || !m.a || !m.b ? '' : m.walkover ? (m.winner === p ? 'kampflos' : '') : m.legs[i])))];
}
const cupTable = (t, p) => table(['Platz', t.doubles ? 'Team' : 'Spieler', 'Spiele', 'Siege', 'Legs'], p.table.map(r => [r.place, cupName(t, r.id), r.played, r.wins, `${r.plus}:${r.minus}`]), 'standings');
/** Tabelle und Plan eines Turniers, "card" zeichnet eine Paarung. */
function planSections(t, p, card) {
  return [p.table && h('section', {}, h('h2', {}, 'Tabelle'), cupTable(t, p)),
    h('section', {}, h('h2', {}, t.kind === 'ko' ? 'Turnierbaum' : 'Alle Spiele'), t.kind === 'ko'
      ? h('div', { class: 'bracket' + (t.doubles ? ' doubles' : ''), tabindex: 0, role: 'group', 'aria-label': 'Turnierbaum, seitlich scrollen' }, p.rounds.map((r, i) => h('div', { class: 'round' }, h('h3', {}, r.name), h('div', { class: 'ties' }, r.matches.map(card)),
        p.third && i === p.rounds.length - 1 && h('div', { class: 'third' }, h('h3', {}, p.third.name), card(p.third)))))
      : h('div', { class: 'rounds' + (t.doubles ? ' doubles' : '') }, p.rounds.map(r => h('div', { class: 'stack' }, h('h3', {}, r.name), r.matches.map(card)))))];
}
/** Bestwerte aus allen beendeten Legs eines Turniers als [Bezeichnung, Wert, Namen]. games: Spiele mit allen Würfen. */
function cupBests(t, games) {
  const sums = new Map();
  for (const g of games.filter(x => x.tournament === t.id && x.status === 'done')) {
    const game = Stats.load(g);
    for (const id of game.players.keys()) sums.set(id, Stats.add(sums.get(id) || Stats.blank(), game, id));
  }
  const best = (label, get, text, low = false) => {
    const all = [...sums].map(([id, s]) => [id, get(s)]).filter(([, v]) => v > 0 && isFinite(v));
    if (!all.length) return null;
    const top = Math[low ? 'min' : 'max'](...all.map(x => x[1])), who = all.filter(x => x[1] === top).map(x => nameOf(x[0]));
    return [label, text(top), who.length > 4 ? `${who.slice(0, 3).join(', ')} und ${who.length - 3} weitere` : who.join(', ')];
  };
  const key = Stats.KEY[t.mode], n = v => Stats.num(v);
  return [best(key.label, key.get, v => Stats.num(v, key.digits)),
    ...(t.mode === 'x01' ? [best('Höchste Aufnahme', s => s.x01.high, n), best('Höchstes Checkout', s => s.x01.checkout, n), best('Meiste 180er', s => s.x01.n180, n),
      best('Kürzestes Leg', s => s.x01.best[t.config.start], v => `${v} Darts`, true)] : [best('Beste Aufnahme', s => s.cricket.best, v => `${v} Treffer`)])].filter(Boolean);
}
/** Plätze 1 bis 3. Ohne Spiel um Platz 3 teilen sich ihn die Verlierer der Halbfinale. */
function podium(t, p) {
  const top = p.places.filter(([n]) => n <= 3), semi = p.rounds.at(-2);
  return t.kind === 'ko' && !p.third && p.done && semi ? [...top, ...semi.matches.filter(m => m.loser).map(m => [3, m.loser])] : top;
}
async function printCup(t, p) {
  const { games } = await api('GET', 'stats'), bests = cupBests(t, games), top = podium(t, p);
  const result = m => (m.walkover ? `${cupName(t, m.winner)} kampflos` : m.legs[0] + m.legs[1] ? m.legs.join(' : ') : '–');
  await printSheet(sheet(p.done ? 'Turnierbericht' : 'Zwischenstand', t.name, `${cupText(t)}, ${dayOf(t.created)}`,
    p.table ? h('section', {}, h('h2', {}, p.done ? 'Endstand' : 'Tabelle'), cupTable(t, p))
      : top.length > 0 && h('ol', { class: 'result' }, [...top, ...p.places.filter(([n]) => n > 3)].map(([n, x]) => h('li', {}, h('span', {}, `${n}. ${cupName(t, x)}`)))),
    bests.length > 0 && h('section', {}, h('h2', {}, 'Bestwerte'), table(['', 'Wert', t.doubles ? 'Spieler' : 'Wer'], bests, 'bests')),
    h('section', {}, h('h2', {}, 'Alle Ergebnisse'), h('div', { class: 'all-results' }, [...p.rounds, ...(p.third ? [{ name: p.third.name, matches: [p.third] }] : [])].map(r => h('div', {}, h('h3', {}, r.name),
      h('ul', {}, r.matches.filter(m => !m.bye).map(m => h('li', {}, h('span', {}, [m.a, m.b].map((x, i) => [i ? ' gegen ' : '', h(x && m.winner === x ? 'strong' : 'span', {}, x ? cupName(t, x) : 'noch offen')])), h('b', {}, result(m)))))))))), `${t.name} ${dayOf(t.created)}`);
}
/** Urkunden für die ersten drei Plätze, im Doppel eine je Spieler. */
function certificates(t, p) {
  const all = podium(t, p).flatMap(([n, x]) => Tournament.team(t, x).map((id, i, team) => ({ n, id, partner: team[1 - i] })));
  const paper = ({ n, id, partner }) => h('div', { class: 'cert' }, clubLogo() || h('div', { class: 'cert-board' }, Board.draw().root), h('h1', {}, 'Urkunde'), h('p', { class: 'place' }, `${n}. Platz`), h('p', { class: 'winner' }, fullName(id)),
    partner && h('p', {}, `im Doppel mit ${fullName(partner)}`), h('p', {}, 'beim Turnier'), h('p', { class: 'cup' }, t.name), h('p', {}, `${gameKind(t)}, ${KINDS[t.kind]}, ${dayOf(t.created)}`), h('p', { class: 'sign' }, 'Unterschrift'));
  const print = list => attempt(() => printSheet(h('div', { class: 'sheet' }, list.map(paper)), `Urkunde ${t.name}`));
  dialog('Urkunden drucken', h('ul', { class: 'people' }, all.map(c => h('li', {}, h('span', {}, fullName(c.id), h('small', {}, `${c.n}. Platz`)), button('Drucken', print([c]), 'small')))),
    all.length > 1 && button(`Alle ${all.length} drucken`, print(all), 'primary wide'));
}
/** Wandtablet im Turnier: die Paarung an seiner Scheibe, groß und mit Startknopf. Startet sie ein anderes Gerät, geht es von selbst ins Spiel. */
async function viewBoard(id) {
  if (!user.tablet) { go('#turnier/' + id); return; }
  const hash = '#scheibe/' + id;
  let shown = '';
  page('#turniere', '', loading());
  const load = async () => {
    const t = await api('GET', 'tournaments/' + id);
    if (location.hash !== hash) return;
    const nr = ownBoard(t);
    if (!nr) { go('#turnier/' + id); return; }
    const p = Tournament.plan(t), m = matchAt(p, nr), key = JSON.stringify(t);
    if (m && m.open && m.open !== seenGame) { go('#spiel/' + m.open); return; }
    if (key === shown) return;
    shown = key;
    const after = p.ready.filter(x => x !== m && !x.board).slice(0, 4), played = m && m.legs[0] + m.legs[1] > 0, more = p.matches.some(x => !x.winner && !x.open);
    if (p.done) touched = Date.now(); // den Sieger noch eine Weile stehen lassen, dann kommt die Pause
    page('#turniere', '', h('div', { class: 'at-board' }, h('p', { class: 'quiet' }, `${t.name}, ${boardName(t, nr)}`),
      p.done ? champion(t, p) : m ? [h('h1', {}, cupName(t, m.a), h('small', {}, 'gegen'), cupName(t, m.b)), h('p', {}, m.name + (played ? `, Stand ${m.legs.join(' : ')}` : '')),
        button(m.open ? 'Weiterspielen' : played ? 'Nächstes Leg starten' : 'Spiel starten', attempt(() => (m.open ? go('#spiel/' + m.open) : startMatch(t, m))), 'primary wide')]
        : more ? [h('h1', {}, 'Gleich geht es weiter'), h('p', {}, 'Für diese Scheibe ist gerade keine Paarung bereit. Die nächste erscheint hier von selbst.')]
          : [h('h1', {}, 'Hier ist Schluss'), h('p', {}, 'Die letzten Spiele laufen an den anderen Scheiben. Der Sieger erscheint hier von selbst.')]),
    after.length > 0 && h('section', {}, h('h2', {}, 'Danach'), h('ul', { class: 'upnext' }, after.map(x => h('li', {}, h('span', {}, `${cupName(t, x.a)} gegen ${cupName(t, x.b)}`, h('small', {}, x.name)))))),
    h('div', { class: 'actions left' }, button('Ganzer Turnierplan', () => go('#turnier/' + id))));
  };
  const poll = setInterval(() => { if (document.visibilityState === 'visible') load().catch(e => { if (e.status === 404 && location.hash === hash) go('#'); }); }, 4000);
  leave = () => clearInterval(poll);
  try { await load(); } catch (e) { if (user) { toast(e.message, true); go('#'); } }
}
async function viewTournament(id) {
  page('#turniere', '', loading());
  let t, shown = '';
  const who = x => cupName(t, x);
  const load = async () => {
    const next = await api('GET', 'tournaments/' + id), key = JSON.stringify(next);
    if (location.hash !== '#turnier/' + id || key === shown) return;
    await meet(next.players);
    if (location.hash !== '#turnier/' + id) return;
    t = next;
    shown = key;
    draw();
  };
  const poll = setInterval(() => { if (document.visibilityState === 'visible' && !document.querySelector('dialog')) load().catch(() => {}); }, 4000);
  leave = () => clearInterval(poll);

  const matchCard = m => h('button', { type: 'button', class: matchClass(m), disabled: m.bye || !m.a || !m.b, onclick: () => details(m) }, matchSides(t, m));
  /** Starten im Einzelfenster der Paarung. Bei mehreren Scheiben wählt man eine freie aus. */
  function starter(m) {
    if (m.winner) return null;
    if (!enters(t, m)) return m.open && button('Zuschauen', () => go('#spiel/' + m.open), 'primary');
    if (m.open || t.boards < 2 || m.games.length && m.board) {
      return button(m.open ? 'Weiterspielen' : m.board ? `An ${boardName(t, m.board)} weiterspielen` : 'Spiel starten', attempt(() => (m.open ? go('#spiel/' + m.open) : startMatch(t, m))), 'primary');
    }
    const p = Tournament.plan(t), busy = [m.a, m.b].filter(x => p.playing.has(x)), free = p.boards.filter(b => !b.busy).map(b => b.nr);
    if (busy.length && !m.games.length) return h('p', { class: 'quiet' }, `${busy.map(who).join(' und ')}: noch in einem anderen Spiel. Danach lässt sich dieses starten.`);
    if (!free.length) return h('p', { class: 'quiet' }, 'Alle Scheiben sind belegt. Sobald eine frei ist, lässt sich dieses Spiel starten.');
    let board = free.includes(m.board) ? m.board : free[0];
    return [choice('Scheibe', free.map(n => [n, boardName(t, n)]), board, v => { board = v; }), button('Spiel starten', attempt(() => startMatch(t, m, board)), 'primary')];
  }
  const goOn = m => (enters(t, m) ? 'Weiterspielen' : 'Zuschauen');
  const versus = m => `${who(m.a)} gegen ${who(m.b)}`, stand = m => m.name + (m.legs[0] + m.legs[1] ? `, ${m.legs.join(' : ')}` : '');
  /** Je Scheibe, was dort läuft oder als Nächstes kommt. */
  const boardCard = ({ nr, match: m, busy }) => h('li', { class: busy ? 'live' : '' }, h('strong', {}, boardName(t, nr)),
    h('span', {}, m ? versus(m) : 'Frei', h('small', {}, m ? stand(m) : 'Gerade ist keine Paarung bereit.')),
    m && (m.open || enters(t, m)) && button(m.open ? goOn(m) : busy ? 'Nächstes Leg' : 'Starten', attempt(() => (m.open ? go('#spiel/' + m.open) : startMatch(t, m))), m.open ? 'small' : 'small primary'));
  function changeBoards() {
    let n = t.boards;
    const links = tabletLinks(n, t);
    const el = dialog('Scheiben', h('div', { class: 'stack' }, choice('So viele Spiele laufen gleichzeitig', BOARDS, n, v => { n = v; links.draw(v); }), links.el,
      button('Speichern', attempt(async () => { t = await api('PUT', `tournaments/${id}/boards`, { boards: n, tablets: links.value() }); shown = JSON.stringify(t); draw(); el.close(); }), 'primary')));
  }
  function changeWriters() {
    const writers = writersPicker(t.writers, t.owner);
    const el = dialog('Wer darf eintragen?', h('div', { class: 'stack' }, h('p', { class: 'quiet' }, 'Gilt für alle Spiele dieses Turniers.'), writers.el,
      button('Speichern', attempt(async () => { t = await api('PUT', `tournaments/${id}/writers`, { writers: writers.value() }); shown = JSON.stringify(t); draw(); el.close(); }), 'primary')));
  }
  const role = () => (t.mine || user.viewer || user.tablet ? '' : t.writes ? 'Du darfst in diesem Turnier eintragen.' : mayEnterCup(t) ? 'Du darfst deine eigenen Spiele eintragen.'
    : `Du siehst zu. Eintragen ${t.owner ? `darf ${t.owner} und` : 'dürfen Admins und'} wer dafür bestimmt ist.`);
  function details(m) {
    const el = dialog(m.name, h('p', {}, h('strong', {}, `${who(m.a)} ${m.legs[0]} : ${m.legs[1]} ${who(m.b)}`), m.walkover ? `, ${who(m.winner)} ${wins(t)} kampflos` : ''),
      m.games.length > 0 && h('ul', { class: 'people' }, m.games.map((g, i) => h('li', {}, h('span', {}, `Leg ${i + 1}: ${who(g.winner)}`), button('Auswertung', () => go('#auswertung/' + g.id), 'small')))),
      h('div', { class: 'stack' },
        starter(m),
        t.mine && !m.winner && [m.a, m.b].map(p => button(`${who(p)} ${wins(t)} kampflos`, () => { el.close(); confirmDialog('Kampflos werten?', `${who(p)} ${wins(t)}, ohne dass zu Ende gespielt wird. Das lässt sich zurücknehmen.`, 'Kampflos werten', () => walkover(m, p)); })),
        t.mine && m.walkover && button('Kampflosen Sieg zurücknehmen', attempt(async () => { await walkover(m, null); el.close(); }))));
  }
  async function walkover(m, winner) {
    t = await api('PUT', `tournaments/${id}/walkover`, { match: m.key, winner });
    shown = JSON.stringify(t);
    draw();
  }
  function draw() {
    const p = Tournament.plan(t), many = t.boards > 1, next = many ? [...p.running, ...p.ready].filter(m => !m.board) : [...p.running, ...p.ready], scroll = document.querySelector('.bracket'), left = scroll ? scroll.scrollLeft : 0, top = window.scrollY;
    page('#turniere', t.name, h('p', { class: 'quiet' }, cupText(t)), role() && !p.done && h('p', { class: 'quiet' }, role()),
      champion(t, p),
      many && !p.done && h('section', {}, h('h2', {}, 'An den Scheiben'), h('ul', { class: 'boards' }, p.boards.map(boardCard))),
      next.length > 0 && h('section', {}, h('h2', {}, many ? 'Danach' : 'Als Nächstes'), h('ul', { class: 'upnext' }, next.slice(0, 6).map(m => h('li', {}, h('span', {}, versus(m), h('small', {}, stand(m))),
        many ? button('Ansehen', () => details(m), 'small') : (m.open || enters(t, m)) && button(m.open ? goOn(m) : 'Starten', attempt(() => (m.open ? go('#spiel/' + m.open) : startMatch(t, m))), m.open ? 'small' : 'small primary')))),
      next.length > 6 && h('p', { class: 'quiet' }, `Danach sind noch ${next.length - 6} weitere Spiele bereit, du findest sie im Plan.`)),
      p.matches.some(m => m.winner && !m.bye) && h('div', { class: 'actions left' }, button(p.done ? 'Turnierbericht drucken' : 'Zwischenstand drucken', attempt(() => printCup(t, p))), p.done && button('Urkunden drucken', () => certificates(t, p))),
      planSections(t, p, matchCard),
      t.mine && h('div', { class: 'actions left' }, !p.done && button('Scheiben ändern', changeBoards), !p.done && button('Wer darf eintragen?', changeWriters), button('Turnier löschen', () => confirmDialog('Turnier löschen?', 'Der Turnierplan verschwindet endgültig. Die gespielten Legs bleiben im Verlauf und in der Statistik.', 'Turnier löschen', async () => { await api('DELETE', 'tournaments/' + id); go('#turniere'); }))));
    const bracket = document.querySelector('.bracket');
    if (bracket) bracket.scrollLeft = left;
    window.scrollTo(0, top);
  }
  try { await load(); } catch (e) { if (user) { toast(e.message, true); go('#turniere'); } }
}

// ---------- Statistik ----------

async function viewStats() {
  page('#statistik', 'Statistik', loading());
  let raw;
  try { raw = (await api('GET', 'stats')).games; } catch (e) { if (user) page('#statistik', 'Statistik', h('p', { class: 'error' }, e.message)); return; }
  if (location.hash !== '#statistik') return;
  if (!raw.length) {
    page('#statistik', 'Statistik', h('div', { class: 'blank' }, h('p', {}, 'Sobald der erste Dart geworfen ist, siehst du hier Schnitt, Trefferbild und Entwicklung.'), can('games') && button('Neues Spiel', () => go('#'), 'primary')));
    return;
  }
  const games = raw.map(g => ({ g, game: Stats.load(g) }));
  let picked = new Map(); // Spieler in der Kurve und ihre Farbe. Sie behalten sie, auch wenn andere dazukommen oder gehen
  const f = { mode: 'x01', days: 0, player: user.player, guests: false, ...store.get('stats', {}) };
  if (!players.some(p => p.id === +f.player)) f.player = (players[0] || {}).id;
  // Spieler ohne Zugang erscheinen nur mit Haken. Ihre Spiele zählen für die Gegner trotzdem
  const thrown = new Set(games.flatMap(x => [...x.game.players.values()].filter(p => p.turns.length).map(p => p.id)));
  const guests = players.some(p => !p.account && thrown.has(p.id)), listed = () => players.filter(p => f.guests || p.account);
  /** Leere Auswahl: Sagt dazu, wenn nur die ausgeblendeten Spieler geworfen haben. */
  const nobody = (text, part) => body.replaceChildren(h('div', { class: 'blank' }, h('p', {}, !f.guests && part.some(x => players.some(p => !p.account && x.game.players.get(p.id)?.turns.length))
    ? 'Hier haben nur Spieler ohne Zugang geworfen. Mit dem Haken oben siehst du sie.' : text)));
  const body = h('div'), set = (k, v) => { f[k] = v; store.set('stats', f); if (k === 'player') picked = new Map(); draw(); };
  // Freier Zeitraum (days = -1), anfangs der laufende Monat. Der Tag steht wie im Datumsfeld als JJJJ-MM-TT
  const today = new Date().toLocaleDateString('sv-SE');
  if (f.days !== -1) Object.assign(f, { from: today.slice(0, 8) + '01', to: today });
  const day = (label, key) => field(label, { type: 'date', value: f[key], onchange: ev => set(key, ev.target.value) });
  const range = h('div', { class: 'filters range' }, day('Von', 'from'), day('Bis', 'to'));
  page('#statistik', 'Statistik', h('div', { class: 'filters' },
    select('Spielart', [['all', 'Alle Würfe'], ...Object.entries(MODES)], f.mode, v => set('mode', v)),
    select('Zeitraum', [[0, 'Gesamt'], [1, 'Heute'], [30, 'Letzte 30 Tage'], [90, 'Letzte 90 Tage'], [365, 'Letzte 12 Monate'], [-1, 'Frei wählen']], f.days, v => set('days', +v))), range,
  guests && h('label', { class: 'check guests' }, h('input', { type: 'checkbox', checked: f.guests, onchange: ev => set('guests', ev.target.checked) }), h('span', {}, 'Auch Spieler ohne Zugang')), body,
  h('p', {}, button('Alle Würfe als Tabelle laden (CSV)', () => exportCsv(games.filter(x => x.g.status !== 'open')))));
  function draw() {
    // „Heute“ zählt ab Mitternacht, die längeren Zeiträume rückwärts ab jetzt
    let since = f.days === 1 ? new Date().setHours(0, 0, 0, 0) / 1000 : f.days ? Date.now() / 1000 - f.days * 86400 : 0, until = Infinity;
    range.hidden = f.days !== -1;
    if (f.days === -1) {
      // Beide Tage zählen ganz mit, ein leeres Feld lässt die Seite offen, vertauschte Tage werden gedreht
      const [from, to] = f.from && f.to && f.from > f.to ? [f.to, f.from] : [f.from, f.to], start = (d, plus) => { const t = new Date(d + 'T00:00'); return t.setDate(t.getDate() + plus) / 1000; };
      since = from ? start(from, 0) : 0;
      if (to) until = start(to, 1);
    }
    const oneDay = f.days === 1 || (f.days === -1 && f.from && f.from === f.to), inTime = games.filter(x => x.g.started >= since && x.g.started < until);
    if (f.mode === 'all') { drawTotal(inTime); return; }
    // Kennzahlen je Spielart zählen erst, wenn das Spiel nicht mehr läuft
    const part = inTime.filter(x => x.g.mode === f.mode && x.g.status !== 'open'), K = Stats.KEY[f.mode];
    const sum = id => part.reduce((s, x) => Stats.add(s, x.game, id), Stats.blank());
    const rows = listed().map(p => [p, sum(p.id)]).filter(r => r[1].games).sort((a, b) => K.get(b[1]) - K.get(a[1]));
    if (!rows.length) { nobody(`In diesem Zeitraum gibt es kein beendetes Spiel ${MODES[f.mode]}.`, part); return; }
    const row = rows.find(r => r[0].id === +f.player) || rows[0], [p, s] = row;
    const trend = Stats.course(f.mode, part, p.id);
    const numbers = Object.entries(s.numbers).map(([n, v]) => [+n, ...v]).sort((a, b) => a[0] - b[0]);
    body.replaceChildren(...[
      h('section', {}, h('h2', {}, 'Vergleich'), h('div', { class: 'scroll' }, h('table', { class: 'data compare' },
        h('thead', {}, h('tr', {}, ['Spieler', K.short, 'Spiele', 'Siege', 'Darts'].map(t => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, rows.map(([q, t]) => h('tr', { class: q === p ? 'cur' : '' }, h('th', { scope: 'row' }, h('button', { type: 'button', 'aria-pressed': q === p, onclick: () => set('player', q.id) }, q.name)),
          h('td', {}, Stats.key(f.mode, t)), h('td', {}, t.games), h('td', {}, t.versus ? `${t.wins} von ${t.versus}` : '–'), h('td', {}, Stats.num(t.darts)))))))),
      h('h2', { class: 'person' }, p.name),
      facts(Stats.facts(f.mode, s)),
      h('section', {}, h('h3', {}, `${K.label} im Verlauf`), courseBox(part, rows.map(r => r[0]), p, oneDay),
      trend.length > 1 && h('details', {}, h('summary', {}, 'Als Tabelle'), table(['Datum', 'Spiel', K.label, 'Gesamt bis dahin'], [...trend].reverse().map(t => [dateOf(t.x.g.started), h('a', { href: '#auswertung/' + t.x.g.id }, gameTitle(t.x.g)), Stats.num(t.v, K.digits, K.unit), Stats.num(t.avg, K.digits, K.unit)])))),
      numbers.length > 0 && h('section', {}, h('h3', {}, 'Trefferquote je Zielzahl'), h('div', { class: 'bars' }, numbers.map(([n, a, b]) => {
        const bar = h('i');
        bar.style.height = b / a * 100 + '%';
        return h('div', { title: `${n === 25 ? 'Bull' : n}: ${b} von ${a} getroffen`, class: 'col' }, h('small', {}, Math.round(b / a * 100)), h('span', {}, bar), h('b', {}, n === 25 ? 'B' : n));
      })), h('p', { class: 'quiet' }, 'In Prozent der Darts auf diese Zahl.')),
      h('section', {}, h('h3', {}, 'Trefferbild'), hitMap(s.hits)),
    ].filter(Boolean));
  }
  /** Verlauf: allein mit jedem Spiel und der ruhigen Linie, im Vergleich nur die ruhigen Linien. */
  function courseBox(part, candidates, chosen, oneDay) {
    const K = Stats.KEY[f.mode], el = h('div', { class: 'stack' }), courses = new Map();
    for (const q of candidates) { const c = Stats.course(f.mode, part, q.id); if (c.length > 1) courses.set(q.id, c); }
    if (!courses.size) { el.append(h('p', { class: 'quiet' }, 'Die Entwicklung erscheint ab dem zweiten Spiel.')); return el; }
    const shown = () => [...picked].filter(([id]) => courses.has(id));
    if (!picked.size || !shown().length && courses.has(chosen.id)) picked = new Map([[chosen.id, 1]]);
    const toggle = id => {
      if (picked.has(id)) { if (shown().length > 1) picked.delete(id); } else {
        for (const old of [...picked.keys()]) if (!courses.has(old)) picked.delete(old); // im Zeitraum nicht dabei, macht Platz
        if (picked.size > 3) { toast('Höchstens vier Spieler gleichzeitig.', true); return; }
        picked.set(id, [1, 2, 3, 4].find(n => ![...picked.values()].includes(n)));
      }
      drawCourse(id);
    };
    function drawCourse(focus) {
      const on = shown(), single = on.length === 1;
      const chips = candidates.filter(q => courses.has(q.id)).map(q => h('button', { type: 'button', class: 'btn small pick', 'data-id': q.id, 'aria-pressed': String(on.some(([id]) => id === q.id)), onclick: () => toggle(q.id) },
        h('i', { class: 'key' + (on.some(([id]) => id === q.id) ? ' s' + picked.get(q.id) : '') }), q.name));
      // Alle Spiele, in denen einer der Gewählten geworfen hat, liegen in gleichem Abstand nebeneinander
      const axis = part.filter(x => on.some(([id]) => courses.get(id).some(t => t.x === x))), at = new Map(axis.map((x, i) => [x, i + 1]));
      const line = (id, key) => courses.get(id).map(t => [at.get(t.x), t[key]]);
      const series = single ? [{ name: 'Spiel', slot: on[0][1], faint: true, points: line(on[0][0], 'v') }, { name: 'Gesamt', slot: on[0][1], points: line(on[0][0], 'avg') }]
        : on.map(([id, slot]) => ({ name: nameOf(id), slot, points: line(id, 'avg') }));
      const value = v => Stats.num(v, K.digits, K.unit);
      el.replaceChildren(...[
        courses.size > 1 && h('div', { class: 'picks', role: 'group', 'aria-label': 'Spieler in der Kurve' }, chips),
        on.length ? h('p', { class: 'quiet' }, single ? 'Punkte: einzelne Spiele. Kräftige Linie: Gesamtschnitt bis dahin.' : 'Gesamtschnitt aus allen Spielen bis dahin.')
          : h('p', { class: 'quiet' }, `${chosen.name} hat hier noch keine zwei Spiele. Die Entwicklung erscheint ab dem zweiten Spiel.`),
        on.length > 0 && lineChart(series, { fit: true, ends: true, xText: i => (oneDay ? timeOf(axis[i - 1].g.started) : dateOf(axis[i - 1].g.started, false)), yText: value,
          label: 'Verlauf. ' + on.map(([id]) => `${nameOf(id)}: von ${value(courses.get(id)[0].avg)} auf ${value(courses.get(id).at(-1).avg)}`).join('. ') }),
      ].filter(Boolean));
      if (focus) el.querySelector(`[data-id="${focus}"]`)?.focus();
    }
    drawCourse();
    return el;
  }
  function drawTotal(part) {
    const sum = id => part.reduce((s, x) => Stats.addTotal(s, x.game, id), Stats.blankTotal());
    const rows = listed().map(p => [p, sum(p.id)]).filter(r => r[1].darts).sort((a, b) => b[1].darts - a[1].darts);
    if (!rows.length) { nobody('In diesem Zeitraum wurde noch nicht geworfen.', part); return; }
    const [p, s] = rows.find(r => r[0].id === +f.player) || rows[0];
    const avg = t => Stats.num(t.points / t.darts, 2), count = v => Stats.num(v);
    const all = rows.reduce((a, [, t]) => ({ darts: a.darts + t.darts, points: a.points + t.points }), { darts: 0, points: 0 });
    body.replaceChildren(
      h('section', {}, h('h2', {}, 'Zusammen'), facts([['Geworfene Darts', count(all.darts)], ['Geworfene Punkte', count(all.points)], ['Schnitt pro Wurf', avg(all)]])),
      h('section', {}, h('h2', {}, 'Vergleich'), h('div', { class: 'scroll' }, h('table', { class: 'data compare' },
        h('thead', {}, h('tr', {}, ['Spieler', 'Darts', 'Punkte', 'Pro Wurf', 'Spiele'].map(t => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, rows.map(([q, t]) => h('tr', { class: q === p ? 'cur' : '' }, h('th', { scope: 'row' }, h('button', { type: 'button', 'aria-pressed': q === p, onclick: () => set('player', q.id) }, q.name)),
          h('td', {}, count(t.darts)), h('td', {}, count(t.points)), h('td', {}, avg(t)), h('td', {}, t.games))))))),
      h('h2', { class: 'person' }, p.name),
      facts(Stats.totalFacts(s)),
      h('section', {}, h('h3', {}, 'Je Spielart'), table(['Spielart', 'Darts', 'Punkte', 'Pro Wurf', 'Spiele'],
        Object.entries(MODES).filter(([m]) => s.modes[m]).map(([m, label]) => [label, count(s.modes[m].darts), count(s.modes[m].points), avg(s.modes[m]), s.modes[m].games]))),
      h('section', {}, h('h3', {}, 'Trefferbild'), hitMap(s.hits)),
    );
  }
  draw();
}
function exportCsv(games) {
  // Tabellenprogramme führen Zellen mit = + - @ am Anfang als Formel aus
  const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t]/.test(s)) s = "'" + s; return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = [['Datum', 'Spiel', 'Spielart', 'Spieler', 'Aufnahme', 'Dart', 'Feld', 'Punkte des Felds', 'Punkte der Aufnahme', 'Überworfen']];
  for (const { g, game } of games) for (const p of game.players.values()) p.turns.forEach((t, i) => {
    const base = [dateOf(g.started), g.id, gameTitle(g), fullName(p.id), i + 1], end = [t.score, t.bust ? 'ja' : 'nein'];
    if (t.sum !== undefined) rows.push([...base, '1 bis 3', 'Summe', t.sum, ...end]);
    t.darts.forEach((d, j) => rows.push([...base, j + 1, Board.speak(d.e), d.s, ...end]));
  });
  saveFile(new Blob(['\ufeff' + rows.map(r => r.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), 'darts', 'csv');
}
function saveFile(blob, name, ending) {
  const url = URL.createObjectURL(blob);
  h('a', { href: url, download: `${name}-${new Date().toLocaleDateString('sv-SE')}.${ending}` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------- Bilder ----------

/** Rechnet ein ausgewähltes Bild klein: das Profilbild quadratisch aus der Mitte, ein Logo im Ganzen. */
async function shrink(file, square) {
  let image;
  try { image = await createImageBitmap(file); } catch { throw new Failure('Dieses Bild lässt sich nicht öffnen. Bitte ein JPG, PNG oder WebP nehmen.'); }
  const { width: w, height: hh } = image, cut = square ? Math.min(w, hh) : 0;
  for (let size = square ? 192 : 256; size >= 64; size -= 32) {
    const scale = Math.min(1, size / Math.max(w, hh)), side = square ? [size, size] : [w * scale, hh * scale].map(v => Math.max(1, Math.round(v)));
    const canvas = h('canvas', { width: side[0], height: side[1] }), ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    if (square) ctx.drawImage(image, (w - cut) / 2, (hh - cut) / 2, cut, cut, 0, 0, size, size);
    else ctx.drawImage(image, 0, 0, ...side);
    const data = canvas.toDataURL('image/png').split(',')[1];
    if (data.length < 250000) return data; // Grenze des Servers: 190.000 Bytes, in dieser Schreibweise 253.000 Zeichen
  }
  throw new Failure('Dieses Bild lässt sich nicht verkleinern. Bitte ein anderes nehmen.');
}
/** Zeile mit Vorschau zum Hochladen, Ersetzen und Entfernen. show() liefert das Bild oder nichts, saved(Antwort) übernimmt die Änderung. */
function pictureRow(label, hint, path, square, show, saved) {
  const row = h('div', { class: 'picture-row' });
  const draw = () => {
    const now = show(), input = h('input', { type: 'file', class: 'sr', accept: 'image/png,image/jpeg,image/webp', 'aria-label': `${label} auswählen`, onchange: attempt(async () => {
      if (!input.files[0]) return;
      saved(await api('PUT', path, { data: await shrink(input.files[0], square) }));
      draw();
      toast(`${label} gespeichert`);
    }) });
    row.replaceChildren(now || h('span', { class: 'blank' + (square ? ' round' : '') }), h('span', {}, h('strong', {}, label), h('small', {}, hint)),
      h('label', { class: 'btn small' }, input, now ? 'Ersetzen' : 'Auswählen'),
      now ? button('Entfernen', attempt(async () => { saved(await api('DELETE', path)); draw(); toast(`${label} entfernt`); }), 'small') : '');
  };
  draw();
  return row;
}
const playerPictures = (id, saved = () => {}) => [['photo', 'Profilbild', 'Wird quadratisch zugeschnitten'], ['logo', 'Vereinslogo', 'Am besten mit durchsichtigem Hintergrund']].map(([kind, label, hint]) => kind === 'logo' && homeLogo(players.find(p => p.id === id))
  ? h('div', { class: 'picture-row' }, logoOf(id), h('span', {}, h('strong', {}, label), h('small', {}, 'Kommt automatisch von dieser Seite, weil „Eigener Verein“ angehakt ist')))
  : pictureRow(label, hint, `players/${id}/${kind}`, kind === 'photo', () => picture(players.find(p => p.id === id), kind), res => { ({ players } = res); saved(); }));

// ---------- Spieler ----------

/** QR-Code, mit dem ein angelegter Spieler seinen eigenen Zugang bekommt. Meldet sich, sobald er ihn eingerichtet hat. */
async function invitePlayer(p, joined) {
  const link = await api('POST', 'admin/invites', { player: p.id });
  const el = showLink(link, `${p.name} einladen`, `${p.first}, scanne den Code mit deinem Handy. Danach wählst du Benutzername und Passwort, deine bisherigen Würfe bleiben. Der Code gilt ${link.days} Tage, nur einmal und nur für dich.`);
  const timer = setInterval(async () => {
    if (!el.isConnected) { clearInterval(timer); return; }
    if (document.visibilityState !== 'visible') return;
    const state = await api('GET', 'state').catch(() => null), now = state && state.user && state.players.find(x => x.id === p.id);
    if (!now || !now.account || !el.isConnected) return;
    clearInterval(timer);
    ({ user, players } = state);
    el.close();
    toast(`${now.name} hat jetzt einen Zugang`);
    joined();
  }, 3000);
}

function viewPlayers() {
  const list = h('ul', { class: 'people' });
  const draw = () => list.replaceChildren(...players.map(p => h('li', {}, picturesOf(p.id), h('span', {}, p.name, (p.nick || p.club || p.account) && h('small', {}, [nickText(p), p.club, p.account && 'mit Zugang'].filter(Boolean).join(', '))),
    p.mine && button('Bilder', () => dialog(`Bilder von ${p.name}`, h('div', { class: 'stack' }, playerPictures(p.id, draw))), 'small'),
    p.mine && button('Bearbeiten', () => {
      const el = dialog('Spieler bearbeiten', form(personFields(p), 'Speichern', async d => {
        players = (await api('PUT', 'players/' + p.id, d)).players;
        el.close();
        draw();
      }));
    }, 'small'),
    p.mine && !p.account && can('invite') && button('Einladen', attempt(() => invitePlayer(p, draw)), 'small'),
    p.mine && !p.account && button('Löschen', () => confirmDialog(`${p.name} löschen?`, 'Der Spieler verschwindet aus der Auswahl und aus der Statistik. In alten Spielen steht dann „Gelöschter Spieler“. Das geht nicht rückgängig.', 'Löschen',
      async () => { players = (await api('DELETE', 'players/' + p.id)).players; draw(); }), 'small'))));
  draw();
  const create = () => {
    const el = dialog('Neuer Spieler', form(personFields(), 'Spieler anlegen', async d => {
      players = (await api('POST', 'players', d)).players;
      el.close();
      draw();
      toast('Spieler angelegt');
    }));
  };
  page('#spieler', 'Spieler', can('players') && [h('div', { class: 'actions left' }, button('Neuer Spieler', create, 'primary')), h('p', { class: 'quiet' }, 'Spieler bleiben gespeichert, bis du sie löschst. Zum Mitspielen brauchen sie keinen eigenen Zugang.')], list);
}

// ---------- Konto und Zugänge ----------

const fullUrl = link => (link.base || location.origin) + link.path;
function qrSvg(url) {
  const code = qrCode(url), n = code.length;
  return Board.svg('svg', { viewBox: `-4 -4 ${n + 8} ${n + 8}`, class: 'qr', role: 'img', 'aria-label': 'QR-Code mit dem Link' }, Board.svg('rect', { x: -4, y: -4, width: n + 8, height: n + 8, fill: '#fff' }),
    Board.svg('path', { fill: '#000', d: code.map((r, y) => r.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : '')).join('')).join('') }));
}
function showLink(link, title, text = `Der Link gilt ${link.days} Tage und nur einmal. Er wird nur jetzt angezeigt.`) {
  const url = fullUrl(link);
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); toast('Link kopiert'); } catch { box.select(); toast('Bitte den markierten Link kopieren'); }
  };
  const box = h('input', { readonly: true, value: url, 'aria-label': 'Link', onfocus: () => box.select() });
  return dialog(title, h('p', {}, text), qrSvg(url), box, h('div', { class: 'actions' },
    navigator.share && button('Teilen', () => navigator.share({ title: 'Dartsboard', text: title, url }).catch(() => {})), button('Link kopieren', copy, 'primary')));
}
/** Aushang: im Druck erscheint nur diese Seite. */
const printPoster = (url, text = 'Mitspielen? Code scannen und Zugang anfragen.') => printSheet(h('div', { class: 'poster' }, h('h1', {}, 'Dartsboard'), h('p', {}, text), qrSvg(url), clubLogo()));
/** Aushang fürs eigene WLAN: erst verbinden, dann die Seite öffnen. Name und Passwort enthalten keine Sonderzeichen. */
const printWlan = w => printSheet(h('div', { class: 'poster two' }, h('h1', {}, 'Dartsboard'),
  h('div', { class: 'steps' },
    h('div', {}, h('h2', {}, '1. Mit dem WLAN verbinden'), qrSvg(`WIFI:T:WPA;S:${w.name};P:${w.password};;`), h('p', {}, 'Name: ', h('strong', {}, w.name)), h('p', {}, 'Passwort: ', h('strong', {}, w.password))),
    h('div', {}, h('h2', {}, '2. Seite öffnen'), qrSvg(w.address), h('p', {}, h('strong', {}, w.address.replace('http://', ''))))),
  h('p', {}, 'Dieses WLAN hat kein Internet. Fragt das Handy nach, bitte verbunden bleiben.'), clubLogo()));
async function printSheet(paper, name) {
  document.querySelectorAll('body > .poster, body > .sheet').forEach(old => old.remove()); // nicht jeder Browser meldet das Ende des Druckens
  document.body.append(paper);
  await Promise.all([...paper.querySelectorAll('img')].map(img => img.decode().then(() => img.matches('.logo') && backLogo(img)).catch(() => {}))); // sonst fehlt das Logo im Druck, wenn es noch lädt
  const title = 'Dartsboard';
  if (name) document.title = name; // schlägt der Browser als Dateinamen vor, wenn man als PDF speichert
  window.addEventListener('afterprint', () => { paper.remove(); document.title = title; }, { once: true });
  window.print();
}
const dayOf = s => dateOf(s, false);
/** Druckseite mit Logo und Überschrift. */
const sheet = (kind, title, about, ...body) => h('div', { class: 'sheet' }, h('header', {}, h('div', {}, h('p', {}, kind), h('h1', {}, title), h('p', {}, about)), clubLogo()), ...body);
const WATCH_DAYS = [[1, '1 Tag'], [7, '1 Woche'], [30, '30 Tage'], [0, 'Unbegrenzt']];
function watchSection(data, load) {
  const link = data.watch_link;
  let days = 1;
  const span = () => choice('Gültig', user.admin ? WATCH_DAYS : WATCH_DAYS.slice(0, 2), days, v => { days = +v; });
  const save = async method => { await api(method, 'admin/watch-key', { days }); await load(); };
  const ask = (title, text, label, method) => {
    const el = dialog(title, h('p', {}, text), span(), h('div', { class: 'actions' }, button('Abbrechen', () => el.close()), button(label, attempt(async () => { await save(method); el.close(); }), 'primary')));
  };
  return h('section', {}, h('h2', {}, 'Zuschauer-Link'),
    h('p', { class: 'quiet' }, link ? 'Wer den Link hat, sieht ohne Anmeldung die laufenden Spiele und Turniere, mit Spitznamen oder Vornamen. Eintragen kann er nichts.'
      : 'Abgeschaltet. Nach dem Einschalten bekommst du einen Link für Zuschauer. Er zeigt ohne Anmeldung die laufenden Spiele und Turniere, mit Spitznamen oder Vornamen.'),
    link ? h('p', {}, h('strong', {}, link.until ? `Gilt bis ${dateOf(link.until)}` : 'Gilt unbegrenzt')) : span(),
    link && h('div', { class: 'qr-left' }, qrSvg(fullUrl(link))),
    h('div', { class: 'actions left' }, link ? [button('Ansehen', () => window.open(fullUrl(link), '_blank', 'noopener'), 'primary'),
      button('Link anzeigen', () => showLink(link, 'Dartsboard live', link.until ? `Dieser Link gilt bis ${dateOf(link.until)}.` : 'Dieser Link gilt, bis du ihn abschaltest oder einen neuen erzeugst.')),
      button('Aushang drucken', () => printPoster(fullUrl(link), 'Zuschauen? Code scannen und live dabei sein.')),
      button('Gültigkeit ändern', () => ask('Gültigkeit ändern', 'Die neue Dauer zählt ab jetzt. Link und QR-Code bleiben gleich.', 'Speichern', 'PUT')),
      button('Neuer Link', () => ask('Neuen Zuschauer-Link erzeugen?', 'Der bisherige Link und sein QR-Code gelten dann nicht mehr.', 'Neuen Link erzeugen', 'POST')),
      button('Abschalten', () => confirmDialog('Zuschauer-Link abschalten?', 'Wer gerade zuschaut, sieht dann nichts mehr.', 'Abschalten', async () => { await api('DELETE', 'admin/watch-key'); await load(); }), 'danger')]
      : button('Zuschauer-Link einschalten', attempt(() => save('POST')), 'primary')));
}
/** Dauerhafter Link für ein festes Gerät, getrennt vom Zuschauer-Link, damit der ablaufen und wechseln kann. */
function screenSection(data, load) {
  const link = data.screen_link, renew = async () => { await api('POST', 'admin/screen-key'); await load(); };
  return h('section', {}, h('h2', {}, 'Bildschirm im Vereinsheim'),
    h('p', { class: 'quiet' }, link ? 'Eingeschaltet. Der Link gilt dauerhaft und ist nur für euren Bildschirm gedacht. Für Gäste gibt es den Zuschauer-Link.'
      : 'Abgeschaltet. Nach dem Einschalten bekommst du einen dauerhaften Link, den du einmal am Bildschirm öffnest. Er zeigt laufende Spiele und Turniere, in den Pausen Uhrzeit und letzte Ergebnisse.'),
    h('div', { class: 'actions left' }, link ? [button('Ansehen', () => window.open(fullUrl(link), '_blank', 'noopener'), 'primary'),
      button('Link anzeigen', () => showLink(link, 'Link für den Bildschirm', 'Öffne ihn einmal am Bildschirm, am besten im Vollbild des Browsers (Taste F11). Gib ihn nicht an Gäste weiter.')),
      button('Neuer Link', () => confirmDialog('Neuen Bildschirm-Link erzeugen?', 'Der bisherige gilt dann nicht mehr, der Bildschirm muss einmal neu eingerichtet werden.', 'Neuen Link erzeugen', renew)),
      button('Abschalten', () => confirmDialog('Bildschirm-Link abschalten?', 'Der Bildschirm zeigt dann keine Spiele mehr.', 'Abschalten', async () => { await api('DELETE', 'admin/screen-key'); await load(); }), 'danger')]
      : button('Bildschirm-Link einschalten', attempt(renew), 'primary')));
}
/** Tablets an der Wand: kein Passwort, ein Link verbindet genau ein Gerät. */
function tabletSection(data, load) {
  const boards = [['', 'Keine feste Scheibe'], ...BOARDS.map(([n]) => [n, `Scheibe ${n}`])];
  const nameField = value => field('Name', { name: 'name', value, maxlength: 30, required: true, autocomplete: 'off', placeholder: 'Scheibe 1' }, 'Steht oben am Tablet und im Pausenbild');
  const boardHint = () => h('p', { class: 'quiet' }, 'Beim Anlegen eines Turniers ist das Tablet für diese Scheibe vorgeschlagen. Dort lässt es sich noch ändern.');
  const connect = link => showLink(link, `${link.name} verbinden`, `Scanne den Code mit der Kamera des Tablets und tippe dort auf „Dieses Gerät verbinden“. Er gilt ${link.days} Tage und nur einmal.`);
  return h('section', {}, h('p', { class: 'quiet' }, 'Für ein Tablet neben der Scheibe, an dem alle spielen. Es braucht kein Passwort, bleibt dauerhaft verbunden und kann nichts löschen oder verwalten.'),
    h('ul', { class: 'people' }, data.users.filter(u => u.role === 'tablet').map(u => h('li', {}, h('span', {}, u.name, h('small', {}, (u.board ? `Turnier-Scheibe ${u.board}, ` : 'ohne feste Scheibe, ') + (u.logins ? `verbunden seit ${dateOf(u.last_login)}` : 'nicht verbunden'))),
      button(u.logins ? 'Neu verbinden' : 'Verbinden', attempt(async () => connect(await api('POST', `admin/users/${u.id}/reset`))), 'small'),
      button('Ändern', () => {
        let board = u.board || '';
        const el = dialog(`${u.name} ändern`, form([nameField(u.name), select('Scheibe', boards, board, v => { board = v; }), boardHint()], 'Speichern', async d => {
          await api('PUT', 'admin/users/' + u.id, { name: d.name, board: +board || null });
          el.close();
          await load();
          toast('Gespeichert');
        }));
      }, 'small'),
      u.logins > 0 && button('Abmelden', () => confirmDialog(`${u.name} abmelden?`, 'Am Tablet geht dann nichts mehr, bis du es neu verbindest.', 'Abmelden', async () => { await api('POST', `admin/users/${u.id}/logout`); await load(); }), 'small'),
      button('Entfernen', () => confirmDialog(`${u.name} entfernen?`, 'Das Tablet verliert den Zugang. Die Spiele, die dort gespielt wurden, bleiben.', 'Entfernen', async () => { await api('DELETE', 'admin/users/' + u.id); await load(); }), 'small')))),
    h('div', { class: 'actions left' }, button('Tablet hinzufügen', () => {
      let board = (BOARDS.find(([n]) => !data.users.some(u => u.board === n)) || [''])[0];
      const el = dialog('Tablet hinzufügen', form([nameField(''), select('Scheibe', boards, board, v => { board = v; }), boardHint()], 'Weiter', async d => {
        const link = await api('POST', 'admin/tablets', { name: d.name, board: +board || null });
        el.close();
        connect(link);
        load();
      }));
    }, 'primary')));
}
const bytes = n => (n >= 1e9 ? `${(n / 1e9).toLocaleString('de-DE', { maximumFractionDigits: 1 })} GB` : n >= 1e6 ? `${(n / 1e6).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB` : `${Math.ceil(n / 1000)} KB`);
function power(action, device) {
  const restart = action === 'reboot';
  const el = dialog(restart ? 'Gerät neu starten?' : 'Gerät herunterfahren?',
    device.playing ? h('p', { class: 'error' }, 'Gerade läuft noch ein Spiel. Die Würfe bleiben gespeichert, aber alle werden unterbrochen.') : '',
    h('p', {}, restart ? 'Das Dartsboard ist danach etwa eine Minute lang nicht erreichbar.' : 'Danach geht das Gerät nur noch vor Ort wieder an. Bei einem Raspberry Pi: Strom kurz trennen oder den Einschaltknopf drücken.'),
    form([h('input', { type: 'text', value: user.username, autocomplete: 'username', hidden: true }), field('Dein Passwort', { name: 'current', type: 'password', autocomplete: 'current-password', required: true })],
      restart ? 'Neu starten' : 'Herunterfahren', async ({ current }) => {
        await api('POST', 'admin/power', { current, action });
        el.close();
        if (!restart) { dialog('Gerät fährt herunter', h('p', {}, 'Warte etwa 30 Sekunden, bevor du den Strom trennst. Bei einem Raspberry Pi blinkt dann die grüne Lampe nicht mehr.')); return; }
        const text = h('p', { role: 'status' }, 'Bitte warten. Die Seite meldet sich, sobald das Gerät wieder da ist.');
        const wait = dialog('Gerät startet neu', text), end = Date.now() + 240000;
        const look = async () => {
          if (!wait.isConnected) return;
          const now = await api('GET', 'admin/device').catch(() => null);
          if (now && now.started > device.started + 5) { wait.close(); toast('Das Gerät ist wieder da'); route(); return; }
          if (Date.now() > end) { text.textContent = 'Das Gerät hat sich noch nicht zurückgemeldet. Bitte vor Ort nachsehen.'; return; }
          setTimeout(look, 3000);
        };
        setTimeout(look, 5000);
      }), button('Abbrechen', () => el.close(), 'wide'));
}
/** Sicherung auswählen, prüfen lassen, gegenüberstellen und erst dann ersetzen. */
function restoreBackup() {
  const el = dialog('Sicherung zurückspielen', h('p', {}, 'Wähle eine Datei, die du hier heruntergeladen hast. Zuerst wird sie nur geprüft.'),
    form([h('input', { type: 'text', value: user.username, autocomplete: 'username', hidden: true }), field('Datei', { name: 'file', type: 'file', accept: '.db', required: true }),
      field('Dein Passwort', { name: 'current', type: 'password', autocomplete: 'current-password', required: true })], 'Prüfen', async ({ file, current }) => {
      const send = replace => api('POST', 'admin/restore', new Blob([JSON.stringify({ current, replace }) + '\n', file]));
      const { file: then, now } = await send(false);
      el.close();
      const line = (label, key) => h('tr', {}, h('th', { scope: 'row' }, label), h('td', {}, now[key]), h('td', {}, then[key]));
      const day = sec => (sec ? dateOf(sec) : '–');
      const sure = dialog('Alles ersetzen?', h('table', { class: 'compare' },
        h('thead', {}, h('tr', {}, h('td'), h('th', { scope: 'col' }, 'Jetzt'), h('th', { scope: 'col' }, 'Sicherung'))),
        h('tbody', {}, line('Zugänge', 'users'), line('Spieler', 'players'), line('Spiele', 'games'),
          h('tr', {}, h('th', { scope: 'row' }, 'Letztes Spiel'), h('td', {}, day(now.last)), h('td', {}, day(then.last))))),
      h('p', {}, 'Der jetzige Stand wird durch die Sicherung ersetzt, auch Zugänge und Passwörter. Eine Kopie davon bleibt auf dem Gerät liegen. Danach melden sich alle neu an, mit dem Passwort aus der Sicherung.'),
      form([], 'Ersetzen', async () => {
        await send(true);
        sure.close();
        user = null;
        go('#');
        route();
        toast('Sicherung zurückgespielt');
      }), button('Abbrechen', () => sure.close(), 'wide'));
    }));
}
const deviceWarnings = d => [d.disk_free < d.disk_total * 0.1 && 'Der Speicher ist fast voll.', d.temperature >= 80 && 'Der Prozessor ist sehr heiß. Bitte für Kühlung sorgen.',
  Math.abs(d.now - Date.now() / 1000) > 300 && `Die Uhr des Geräts geht falsch, dort ist es ${dateOf(d.now)}. Neue Spiele bekommen ein falsches Datum. Mit Internet stellt sie sich von selbst.`].filter(Boolean);
/** Zustand des Rechners, auf dem das Dartsboard läuft, und Sicherung der Datenbank. */
function deviceSection(update) {
  const version = h('span', {}, 'wird geprüft …');
  update.then(u => { version.textContent = { new: 'Update verfügbar', current: 'Aktuell', off: 'Prüfung ausgeschaltet' }[u.state] || 'Nicht prüfbar, kein Kontakt zu GitHub'; });
  const body = h('div', { class: 'stack' }, loading());
  const load = async () => {
    let d;
    try { d = await api('GET', 'admin/device'); } catch (e) { body.replaceChildren(h('p', { class: 'error' }, e.message)); return; }
    body.replaceChildren(...deviceWarnings(d).map(w => h('p', { class: 'error' }, w)), facts([
      ['Gerät', d.model || d.host], d.address && ['Adresse im Netz', `${d.address}:${d.port}`], d.temperature !== null && ['Temperatur', `${d.temperature} °C`],
      ['Freier Speicher', `${bytes(d.disk_free)} von ${bytes(d.disk_total)}`], d.memory_total && ['Freier Arbeitsspeicher', `${bytes(d.memory_free)} von ${bytes(d.memory_total)}`],
      d.started && ['Gestartet', dateOf(d.started)], ['Programm', version], ['Dartsboard aktualisiert', dateOf(d.updated)], ['Datenbank', bytes(d.database)],
      ['Letzte Sicherung', d.last_backup ? dateOf(d.last_backup) : 'Noch keine'],
    ].filter(Boolean)), h('div', { class: 'actions left' }, button('Sicherung herunterladen', ask, 'primary'), d.restore ? button('Sicherung zurückspielen', restoreBackup) : '', button('Werte neu laden', attempt(load))),
      d.wlan ? h('div', { class: 'stack' }, h('p', {}, 'Ohne bekanntes WLAN öffnet das Gerät sein eigenes: ', h('strong', {}, d.wlan.name), ', Passwort ', h('strong', {}, d.wlan.password)),
        h('div', { class: 'actions left' }, button('WLAN-Aushang drucken', () => printWlan(d.wlan)))) : '',
      d.power ? h('div', { class: 'actions left' }, button('Neu starten', () => power('reboot', d)), button('Herunterfahren', () => power('poweroff', d))) : '',
      d.restore ? '' : h('p', { class: 'quiet' }, 'Zurückspielen geht auf diesem Gerät nur in der Konsole: dartsboard-admin restore DATEI'));
  };
  const ask = () => {
    const el = dialog('Sicherung herunterladen', h('p', {}, 'Die Datei enthält alle Spieler, Zugänge und Spiele. Bewahre sie so auf, dass kein Fremder sie bekommt, am besten nicht auf demselben Gerät.'),
      form([h('input', { type: 'text', value: user.username, autocomplete: 'username', hidden: true }), field('Dein Passwort', { name: 'current', type: 'password', autocomplete: 'current-password', required: true })], 'Herunterladen', async d => {
        saveFile(await api('POST', 'admin/backup', d), 'dartsboard-sicherung', 'db');
        el.close();
        toast('Sicherung erstellt');
        await load();
      }));
  };
  load();
  return h('section', {}, body);
}
function requestSection(data, load) {
  const link = data.request_link;
  const key = (label, method, cls = '') => button(label, attempt(async () => { await api(method, 'admin/request-key'); await load(); }), cls);
  if (!link && !user.admin) return '';
  return h('section', {}, h('h2', {}, 'Zugang per QR-Code anfragen'),
    h('p', { class: 'quiet' }, link ? 'Wer den Code scannt, kann einen Zugang anfragen. Hinein kommt nur, wer freigegeben wird.'
      : 'Abgeschaltet. Nach dem Einschalten bekommst du einen QR-Code zum Aushängen. Wer ihn scannt, kann einen Zugang anfragen, den du freigeben musst.'),
    link && h('div', { class: 'qr-left' }, qrSvg(fullUrl(link))),
    h('div', { class: 'actions left' }, link ? [button('Aushang drucken', () => printPoster(fullUrl(link)), 'primary'),
      button('Link anzeigen', () => showLink(link, 'Link zum Anfragen', 'Dieser Link führt zum selben Formular wie der QR-Code.')),
      user.admin && button('Neuer QR-Code', () => confirmDialog('Neuen QR-Code erzeugen?', 'Bereits ausgehängte Codes gelten dann nicht mehr.', 'Neuen Code erzeugen', async () => { await api('POST', 'admin/request-key'); await load(); })),
      user.admin && button('Abschalten', () => confirmDialog('Anfragen abschalten?', 'Ausgehängte Codes gelten dann nicht mehr.', 'Abschalten', async () => { await api('DELETE', 'admin/request-key'); await load(); }), 'danger')]
      : key('QR-Code einschalten', 'POST', 'primary')));
}
function approveDialog(q, load) {
  const free = players.filter(p => !p.account && p.mine), same = free.find(p => p.name.toLowerCase() === q.name.toLowerCase());
  let who = same ? String(same.id) : '', given = { role: 'user' };
  const el = dialog(`${q.name} freigeben`, free.length ? select('Spieler', [['', `Neuer Spieler „${q.name}“`], ...free.map(p => [p.id, `${p.name} (bisherige Würfe übernehmen)`])], who, v => { who = v; })
    : h('p', {}, `${q.name} kann sich danach anmelden.`), rolePicker('user', null, v => { given = v; }),
  h('div', { class: 'actions' }, button('Abbrechen', () => el.close()), button('Freigeben', attempt(async () => {
    const { name } = await api('POST', `admin/requests/${q.id}/approve`, { ...given, ...(who ? { player: +who } : {}) });
    ({ players } = await api('GET', 'state'));
    await load(); // erst die Liste, dann schließen, sonst ist kurz ein alter Eintrag antippbar
    el.close();
    toast(`${name} kann sich jetzt anmelden.`);
  }), 'primary')));
}
const ROLES = [['viewer', 'Zuschauer', 'Laufende Spiele, Turniere, Verlauf und Statistik ansehen. Eintragen geht nicht, und in der Spielerliste steht er nicht.'],
  ['user', 'Benutzer', 'Mitspielen, eigene Spiele eintragen und Statistik ansehen. In fremde Spiele und Turniere eintragen geht nur, wenn deren Ersteller es erlaubt.'],
  ['admin', 'Admin', 'Darf alles, auch Zugänge verwalten und in jedes Spiel eingreifen.']];
const RIGHTS = [['games', 'Spiele anlegen'], ['tournaments', 'Turniere anlegen'], ['players', 'Neue Spieler anlegen'], ['tablet', 'Spiele an Wandtablets schicken'],
  ['invite', 'Personen einladen', 'Auch Anfragen freigeben, immer als Benutzer oder Zuschauer'], ['visits', 'Andere Vereine einladen'], ['watch', 'Zuschauer-Link verwalten', 'Höchstens für eine Woche'],
  ['correct', 'Eingetragene Würfe korrigieren', 'In allen Spielen, auch in beendeten']];
const USER_RIGHTS = ['games', 'tournaments', 'players', 'tablet'];
/** Rolle in Worten, mit dem, was vom üblichen Benutzer abweicht. */
function roleText({ role, rights }) {
  if (role === 'viewer' || role === 'admin') return ROLES.find(r => r[0] === role)[1];
  const names = list => list.map(([, name]) => name).join(', '), extra = RIGHTS.filter(([k]) => rights.includes(k) && !USER_RIGHTS.includes(k)), less = RIGHTS.filter(([k]) => !rights.includes(k) && USER_RIGHTS.includes(k));
  return 'Benutzer' + (extra.length ? `, darf auch: ${names(extra)}` : '') + (less.length ? `, darf nicht: ${names(less)}` : '');
}
/** Rolle auswählen, beim Benutzer dazu Haken für einzelne Funktionen. Haken und Admins vergibt nur ein Admin. */
function rolePicker(role, rights, onchange) {
  const hint = h('p', { class: 'quiet' }), boxes = h('div', { class: 'links' }), has = new Set(rights && role !== 'viewer' && role !== 'admin' ? rights : USER_RIGHTS);
  let now = ['viewer', 'admin'].includes(role) ? role : 'user';
  const tell = () => onchange({ role: now, ...(now === 'user' && user.admin ? { rights: [...has] } : {}) });
  const draw = () => {
    hint.textContent = ROLES.find(r => r[0] === now)[2];
    boxes.replaceChildren(...(now === 'user' && user.admin ? [h('fieldset', { class: 'rights' }, h('legend', {}, 'Darf außerdem'), RIGHTS.map(([k, name, about]) => h('label', { class: 'check' },
      h('input', { type: 'checkbox', checked: has.has(k), onchange: ev => { has[ev.target.checked ? 'add' : 'delete'](k); tell(); } }), h('span', {}, name, about && h('small', {}, about)))))] : []));
  };
  draw();
  return h('div', { class: 'stack' }, select('Rolle', user.admin ? ROLES : ROLES.slice(0, 2), now, v => { now = v; draw(); tell(); }), hint, boxes);
}
async function viewAccount() {
  const fields = personFields(ownDetails(), true);
  page('#konto', 'Dein Zugang', h('section', { class: 'narrow' }, form([
    user.player ? fields : fields[0],
    field('Benutzername', { name: 'username', value: user.username, required: true, autocomplete: 'username', autocapitalize: 'none' }),
    field('Neues Passwort', { name: 'password', type: 'password', autocomplete: 'new-password', minlength: 12 }, `Leer lassen, wenn es bleiben soll. ${PASSWORD_HINT}`),
    field('Bisheriges Passwort', { name: 'current', type: 'password', required: true, autocomplete: 'current-password' }),
  ], 'Änderungen speichern', async d => { await api('POST', 'account', d); await start(); toast('Änderungen gespeichert'); }),
  user.player && !user.viewer && h('div', { class: 'device' }, h('h2', {}, 'Deine Bilder'), playerPictures(user.player), h('p', { class: 'quiet' }, 'Alle Mitspieler sehen sie neben deinem Namen.')),
  h('div', { class: 'stack' }, button('Abmelden', attempt(logout), 'wide'), button('Auf allen anderen Geräten abmelden', attempt(async () => {
    const { count } = await api('POST', 'logout/others');
    toast(count ? `${count === 1 ? 'Eine andere Anmeldung' : count + ' andere Anmeldungen'} beendet` : 'Du bist sonst nirgends angemeldet');
  }), 'wide')),
  h('div', { class: 'device' }, h('h2', {}, 'Dieses Gerät'), choice('Darstellung', [['auto', 'Automatisch'], ['light', 'Hell'], ['dark', 'Dunkel']], Theme.get(), Theme.set),
    !installed && button('Als App installieren', attempt(installApp), 'wide'))));
}

// ---------- Verwaltung (Admin; Einladungen und Anfragen auch, wer einladen darf) ----------

const openRequests = (data, load) => data.requests.length > 0 && h('section', {}, h('h2', {}, 'Offene Anfragen'), h('ul', { class: 'people' }, data.requests.map(q =>
      h('li', {}, h('span', {}, q.name, h('small', {}, `angefragt am ${dateOf(q.created)}`)), button('Freigeben', () => approveDialog(q, load), 'small primary'),
        button('Ablehnen', () => confirmDialog(`Anfrage von ${q.name} ablehnen?`, 'Die Anfrage wird gelöscht.', 'Ablehnen', async () => { await api('DELETE', 'admin/requests/' + q.id); await load(); }), 'small')))));
function inviteForm(data, load) {
  let who = '', given = { role: 'user' };
  const name = h('input', { id: 'invite-name', maxlength: 30, required: true, autocomplete: 'off' }), last = h('input', { id: 'invite-last', maxlength: 30, autocomplete: 'off' });
  const free = players.filter(p => !p.account && p.mine);
  const nameField = h('div', { class: 'pair' }, h('div', { class: 'field' }, h('label', { for: 'invite-name' }, 'Vorname'), name), h('div', { class: 'field' }, h('label', { for: 'invite-last' }, 'Nachname'), last));
  return h('form', { class: 'narrow', onsubmit: attempt(async ev => {
      ev.preventDefault();
      const link = await api('POST', 'admin/invites', { ...given, ...(who ? { player: +who } : { name: name.value, last: last.value }) });
      showLink(link, `Einladung für ${link.name}`);
      load();
    }) }, free.length > 0 && select('Für wen', [['', 'Neue Person'], ...free.map(p => [p.id, `${p.name} (bisherige Würfe übernehmen)`])], '', v => { who = v; nameField.hidden = !!v; name.required = !v; }),
    nameField, rolePicker('user', null, v => { given = v; }),
    h('button', { class: 'btn primary wide' }, 'Einladungslink erstellen'));
}
const openInvites = (data, load) => data.invites.length > 0 && h('div', {}, h('h2', {}, 'Offene Einladungen'), h('ul', { class: 'people' }, data.invites.map(i => h('li', {}, h('span', {}, i.name, h('small', {}, `${roleText(i)}, gilt bis ${dateOf(i.expires)}`)),
      i.mine && button('Neuer Link', attempt(async () => { showLink(await api('POST', `admin/invites/${i.id}/renew`), `Einladung für ${i.name}`); load(); }), 'small'),
      i.mine && button('Zurückziehen', attempt(async () => { await api('DELETE', 'admin/invites/' + i.id); load(); }), 'small')))));
const userList = (data, load) => h('div', {}, h('h2', {}, 'Zugänge'), h('ul', { class: 'people' }, data.users.filter(u => u.role !== 'tablet').map(u => h('li', {}, h('span', {}, u.name, h('small', {}, [u.username, roleText(u), !u.active && 'gesperrt'].filter(Boolean).join(', ')), h('small', {}, u.last_login ? `Letzte Anmeldung: ${dateOf(u.last_login)}` : 'Noch nicht angemeldet', u.logins > 0 && `, ${u.logins === 1 ? 'eine Anmeldung' : u.logins + ' Anmeldungen'} offen`)),
      !u.own && button('Verwalten', () => {
        const act = (path, method, data2) => attempt(async () => { await api(method, 'admin/users/' + u.id + path, data2); await load(); el.close(); });
        let next = null;
        const save = button('Rolle und Funktionen speichern', attempt(async () => { await api('PUT', 'admin/users/' + u.id, next); await load(); el.close(); toast(`Gespeichert für ${u.name}`); }), 'primary');
        save.disabled = true;
        const el = dialog(u.name, h('div', { class: 'stack' },
          rolePicker(u.role, u.rights, v => { next = v; save.disabled = false; }), save, h('hr'),
          button('Link für neues Passwort', attempt(async () => { const link = await api('POST', `admin/users/${u.id}/reset`); el.close(); showLink(link, `Neues Passwort für ${u.name}`); })),
          u.logins > 0 && button('Überall abmelden', attempt(async () => { await api('POST', `admin/users/${u.id}/logout`); await load(); el.close(); toast(`${u.name} ist überall abgemeldet`); })),
          button(u.active ? 'Zugang sperren' : 'Zugang entsperren', act('', 'PUT', { active: !u.active })),
          button('Zugang löschen', () => { el.close(); confirmDialog(`Zugang von ${u.name} löschen?`, 'Anmelden geht dann nicht mehr. Der Spieler und seine Würfe bleiben, bis du ihn unter Spieler löschst.', 'Zugang löschen', async () => {
            await api('DELETE', 'admin/users/' + u.id);
            ({ players } = await api('GET', 'state'));
            load();
          }); }, 'danger')));
      }, 'small')))));
const count = (n, one, many) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
/** Bereiche der Verwaltung: Adresse, Titel, Symbol, wer darf, Stand für die Übersicht, Inhalt der Unterseite. */
/** Schalter für die Animationen im Spiel, gelten für alle Geräte. */
function effectSection(d) {
  const row = (key, name, about) => {
    const box = h('input', { type: 'checkbox', checked: d.effects[key], onchange: async () => {
      box.disabled = true;
      try {
        d.effects = (await api('PUT', 'admin/effects', { ...d.effects, [key]: box.checked })).effects;
        toast(`${name} ${box.checked ? 'eingeschaltet' : 'ausgeschaltet'}`);
      } catch (e) { box.checked = !box.checked; toast(e.message, true); }
      box.disabled = false;
    } });
    return h('label', { class: 'check' }, box, h('span', {}, name, h('small', {}, about)));
  };
  return h('section', { class: 'narrow' }, h('h2', {}, 'Animationen'), h('p', { class: 'quiet' }, 'Gilt auf allen Geräten und auf dem Bildschirm im Vereinsheim, auch in laufenden Spielen. Gezählt wird ohne Animation genauso.'),
    row('feuerwerk', 'Feuerwerk', 'Nach einer 180'), row('fruehstueck', 'Frühstück', 'Nach 5, 20 und 1'), row('lolli', 'Trost-Lolli', 'Nach dreimal der einfachen 1'),
    row('madhouse', 'Madhouse', 'Mit 2 Rest, wenn nur noch die Doppel 1 hilft'));
}
const AREAS = [
  ['personen', 'Personen', 'people', () => can('invite'),
    d => [user.admin && count(d.users.filter(u => u.role !== 'tablet').length, 'Zugang', 'Zugänge'), d.invites.length ? count(d.invites.length, 'offene Einladung', 'offene Einladungen') : !user.admin && 'Einladen und Anfragen freigeben'].filter(Boolean).join(', '),
    (d, load) => [openRequests(d, load), h('h2', {}, 'Einladen'), inviteForm(d, load), openInvites(d, load), user.admin && userList(d, load), requestSection(d, load)]],
  ['vereine', 'Vereine einladen', 'pin', () => can('visits'),
    d => (!d.venue ? 'Adresse des Vereinsheims fehlt noch' : d.visits.length ? `${d.visits[0].club}, ${whenText(d.visits[0])}${d.visits.length > 1 ? ` und ${d.visits.length - 1} weitere` : ''}` : 'Kein Termin geplant'),
    (d, load) => [visitSection(d, load)]],
  ['zuschauen', () => (user.admin ? 'Zuschauer und Bildschirm' : 'Zuschauer-Link'), 'eye', () => can('watch'),
    d => [d.watch_link ? (d.watch_link.until ? `Zuschauer-Link gilt bis ${dateOf(d.watch_link.until)}` : 'Zuschauer-Link gilt unbegrenzt') : 'Zuschauer-Link aus', user.admin && `Bildschirm ${d.screen_link ? 'an' : 'aus'}`].filter(Boolean).join(', '),
    (d, load) => [watchSection(d, load), user.admin && screenSection(d, load)]],
  ['tablets', 'Wandtablets', 'tablet', () => user.admin,
    d => { const all = d.users.filter(u => u.role === 'tablet'); return all.length ? `${all.filter(u => u.logins).length} von ${all.length} verbunden` : 'Noch keines eingerichtet'; },
    (d, load) => [tabletSection(d, load)]],
  ['aussehen', 'Aussehen', 'drop', () => user.admin, () => 'Farben, Vereinslogo und Animationen',
    d => [h('section', {}, h('h2', {}, 'Farben'), h('p', { class: 'quiet' }, 'Farben der Seite und der Dartscheibe, für alle Benutzer.'), h('div', { class: 'actions left' }, button('Farben anpassen', () => go('#farben')))),
      h('section', { class: 'narrow' }, h('h2', {}, 'Vereinslogo'), h('p', { class: 'quiet' }, 'Steht oben auf jeder Seite, im Spiel und auf der Anmeldeseite. Dort sieht es auch, wer nicht angemeldet ist.'),
      pictureRow('Vereinslogo', 'Am besten mit durchsichtigem Hintergrund', 'admin/club-logo', false, clubLogo, res => { ({ club } = res); document.querySelector('.top .brand').replaceWith(brand()); })), effectSection(d)]],
  ['geraet', 'Gerät und Sicherung', 'server', () => user.admin, () => 'Wird geladen …', (d, load, update) => [deviceSection(update)]],
];
const titleOf = area => (typeof area[1] === 'function' ? area[1]() : area[1]);
/** Ohne Bereich die Übersicht: was ansteht, darunter alle Bereiche mit ihrem Stand. */
async function viewAdmin(part) {
  if (!mayManage()) { go('#konto'); return; }
  const area = AREAS.find(a => a[0] === part && a[3]());
  if (part && !area) { go('#verwaltung'); return; }
  const admin = h('div', { class: 'admin' }, loading());
  if (area) page('#verwaltung', '', h('div', {}, h('a', { class: 'crumb', href: '#verwaltung' }, icon('back'), 'Verwaltung'), h('h1', {}, titleOf(area))), admin);
  else page('#verwaltung', 'Verwaltung', admin);
  const updateBox = h('div', { class: 'hint', hidden: true });
  const update = user.admin && (!area || part === 'geraet') && askUpdate(true);
  if (update) update.then(u => {
    if (u.state !== 'new') return;
    updateBox.replaceChildren(h('p', {}, h('strong', {}, 'Update verfügbar'), `, veröffentlicht am ${dateOf(u.released)}. Installieren in der Konsole des Geräts, Daten und Einstellungen bleiben: `, h('code', {}, 'dartsboard-admin update')));
    updateBox.hidden = false;
  });
  const device = !area && user.admin && api('GET', 'admin/device').then(d => deviceWarnings(d)[0] || (d.last_backup ? `Letzte Sicherung am ${dateOf(d.last_backup)}` : 'Noch keine Sicherung')).catch(() => 'Zustand, Sicherung und Programm');
  const load = attempt(async () => {
    const data = await api('GET', 'admin');
    if (area) { admin.replaceChildren(...[updateBox, ...area[5](data, load, update)].filter(Boolean)); return data; }
    admin.replaceChildren(...[updateBox, openRequests(data, load), h('ul', { class: 'areas' }, AREAS.filter(a => a[3]()).map(a => {
      const state = h('small', {}, a[4](data));
      if (a[0] === 'geraet') device.then(text => { state.textContent = text; });
      return h('li', {}, h('a', { href: '#verwaltung/' + a[0] }, icon(a[2]), h('span', {}, titleOf(a), state), icon('next')));
    }))].filter(Boolean));
    return data;
  });
  load();
}

// ---------- Farben (nur Admin) ----------

const COLOR_ROWS = [['farbe', 'Hauptfarbe', 'Seitenkopf, Knöpfe und Spielstand'], ['farbe_rot', 'Dartscheibe Rot', 'Doppel, Triple und Bull'], ['farbe_gruen', 'Dartscheibe Grün', 'Doppel, Triple und Ring'],
  ['hell_hintergrund', 'Hintergrund', 'Darstellung Hell'], ['hell_text', 'Schrift', 'Darstellung Hell'], ['dunkel_hintergrund', 'Hintergrund', 'Darstellung Dunkel'], ['dunkel_text', 'Schrift', 'Darstellung Dunkel']];
// Werte in der Reihenfolge von COLOR_ROWS
const PALETTES = [
  ['Dartsgrün', Object.values(Theme.DEFAULTS)],
  ['Blau', ['#0d4a8f', '#f23c14', '#17d32b', '#eef3f9', '#14263a', '#101d2c', '#eaf1f8']],
  ['Weinrot', ['#8a1c32', '#f23c14', '#17d32b', '#f6f1f2', '#2b1a1e', '#23151a', '#f7edef']],
  ['Schwarz und Gelb', ['#ffd500', '#f23c14', '#17d32b', '#f4f4f2', '#1c1c1c', '#161616', '#f4f4f0']],
  ['Orange', ['#b8480b', '#f23c14', '#17d32b', '#f5f3f1', '#2a1f18', '#211915', '#f6f0ec']],
  ['Violett', ['#5b3a9e', '#f23c14', '#17d32b', '#f2f0f8', '#201a30', '#1a1528', '#f0ecf8']],
];
async function viewColors() {
  if (!user.admin) { go('#verwaltung'); return; }
  let saved = { ...Theme.DEFAULTS }, c = {};
  const inputs = {}, warning = h('p', { class: 'error', role: 'status' });
  const sample = dark => {
    const board = Board.draw().root;
    board.setAttribute('aria-hidden', 'true');
    const el = h('div', { class: 'preview', role: 'img', 'aria-label': `Vorschau in der Darstellung ${dark ? 'Dunkel' : 'Hell'}` }, h('header', {}, h('span', {}, user.name, ' ', h('small', {}, 'T20 5 1')), h('b', {}, '301')),
      h('div', {}, h('div', { class: 'stack' }, h('strong', {}, dark ? 'Dunkel' : 'Hell'), h('span', { class: 'quiet' }, 'Noch 20 Punkte'), h('span', { class: 'link' }, 'Zum Turnier'), h('span', { class: 'btn primary' }, 'Eintragen')), board));
    return { el, paint: () => Theme.paint(el, c, dark) };
  };
  const samples = [sample(false), sample(true)];
  function check() {
    samples.forEach(s => s.paint());
    const far = (a, b) => Math.hypot(...Theme.rgb(a).map((v, i) => v - Theme.rgb(b)[i])), notes = [];
    for (const [key, text] of [['hell', 'Hell'], ['dunkel', 'Dunkel']]) {
      if (Theme.contrast(c[key + '_text'], c[key + '_hintergrund']) < 4.5) notes.push(`${text}: Schrift und Hintergrund sind sich zu ähnlich. So lässt es sich nicht speichern.`);
      if (far(c.farbe, c[key + '_hintergrund']) < 40) notes.push(`${text}: Knöpfe heben sich kaum vom Hintergrund ab.`);
    }
    if (far(c.farbe_rot, c.farbe_gruen) < 60) notes.push('Rot und Grün der Dartscheibe sind kaum zu unterscheiden.');
    warning.textContent = notes.join(' ');
  }
  const fill = next => { c = { ...next }; for (const [key] of COLOR_ROWS) { inputs[key][0].value = inputs[key][1].value = c[key]; inputs[key][1].setCustomValidity(''); } check(); };
  const rows = COLOR_ROWS.map(([key, label, use]) => {
    const picker = h('input', { type: 'color', 'aria-label': `${label} (${use}) auswählen`, oninput: () => { c[key] = code.value = picker.value; code.setCustomValidity(''); check(); } });
    const code = h('input', { 'aria-label': `${label} (${use}) als Farbcode`, maxlength: 7, spellcheck: 'false', autocapitalize: 'none', oninput: () => {
      const ok = /^#[0-9a-f]{6}$/i.test(code.value);
      code.setCustomValidity(ok ? '' : 'Bitte eine Farbe wie #0b5d45 angeben.');
      if (ok) { c[key] = picker.value = code.value.toLowerCase(); check(); }
    } });
    inputs[key] = [picker, code];
    return h('div', { class: 'color-row' }, h('span', {}, label, h('small', {}, use)), picker, code);
  });
  const palettes = PALETTES.map(([name, colors]) => button([h('span', { class: 'swatches' }, [0, 3, 5].map(i => { const s = h('i'); s.style.background = colors[i]; return s; })), name],
    () => fill(Object.fromEntries(COLOR_ROWS.map(([key], i) => [key, colors[i]]))), 'small'));
  page('#verwaltung', 'Farben', h('p', { class: 'quiet' }, 'Eine Vorlage wählen oder jede Farbe einzeln anpassen. Für alle sichtbar wird es erst nach dem Speichern.'),
    h('div', { class: 'palettes' }, palettes), h('div', { class: 'previews' }, samples.map(s => s.el)), warning,
    h('form', { class: 'narrow stack', onsubmit: attempt(async ev => {
      ev.preventDefault();
      const res = await api('PUT', 'admin/colors', c);
      saved = res.colors;
      Theme.colors(saved);
      await updateAppIcon(res.icon);
      showIcon();
      toast('Farben gespeichert');
    }) }, h('div', { class: 'color-rows' }, rows), h('div', { class: 'actions left' }, h('button', { class: 'btn primary' }, 'Farben speichern'), button('Änderungen verwerfen', () => fill(saved)), button('Zurück', () => go('#verwaltung/aussehen')))));
  fill(saved);
  await attempt(async () => { saved = (await api('GET', 'state')).colors; if (location.hash === '#farben') fill(saved); })();
}
/** Zeichnet das App-Symbol in den neuen Farben. Läuft unbemerkt, sobald ein Admin die Seite nutzt. */
async function updateAppIcon(version) {
  if (!version) return;
  try {
    const image = h('img', { src: '/icon.svg?v=' + version }), canvas = h('canvas', { width: 512, height: 512 }), ctx = canvas.getContext('2d');
    await image.decode();
    const [r, g, b] = Theme.rgb((await api('GET', 'state')).colors.farbe);
    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`; // bis an den Rand, Android schneidet das Symbol selbst zu
    ctx.fillRect(0, 0, 512, 512);
    ctx.drawImage(image, 0, 0, 512, 512);
    await api('PUT', 'admin/app-icon', { version, data: canvas.toDataURL('image/png').split(',')[1] });
  } catch { /* nächster Versuch beim nächsten Laden */ }
}
const showIcon = () => { document.querySelector('link[rel=icon]').href = '/icon.svg?' + Date.now(); };

// ---------- Zuschauen ----------

/** Nur ansehen: alles, was gerade läuft. Mit Link ohne Anmeldung, für das Handy zu Hause oder ("screen") den Bildschirm im Vereinsheim,
    der ohne Bedienung auskommen muss. Ohne Link die Startseite für angemeldete Zuschauer. */
function viewWatch(token, screen = false) {
  let alive = true, version = '', timer, lock = null, program = '', idle = false, ticker;
  const before = players, net = h('span', { class: 'net', role: 'status' }), cheers = screen && cheerleader();
  let main = h('main', {}, loading());
  const awake = async () => { try { if (alive && document.visibilityState === 'visible') lock = await navigator.wakeLock.request('screen'); } catch { /* nicht überall möglich */ } };
  const back = () => { awake(); if (document.visibilityState === 'visible') { clearTimeout(timer); load(); } };
  leave = () => { alive = false; clearTimeout(timer); clearInterval(ticker); if (cheers) cheers.stop(); window.removeEventListener('resize', fit); document.documentElement.style.fontSize = ''; document.removeEventListener('visibilitychange', back); if (lock) lock.release().catch(() => {}); players = before; };
  document.addEventListener('visibilitychange', back);
  awake();
  if (!token) { page('#', '', loading()); main = app.querySelector('main'); }
  app.className = 'watch';
  if (token) app.replaceChildren(h('header', { class: 'bar' }, clubLogo(), h('h1', {}, 'Dartsboard live'), net,
    document.fullscreenEnabled && button('Vollbild', () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}), 'small')), main);

  const base = 'watch' + (screen ? ' screen' : '');
  if (screen) {
    app.className = base;
    const tick = () => {
      const shift = showClock(main.querySelector('.clock'));
      main.style.translate = idle ? shift : '';
    };
    ticker = setInterval(tick, 2000);
    main.addEventListener('drawn', tick);
    main.addEventListener('drawn', fit);
    window.addEventListener('resize', fit);
  }
  /** Am Bildschirm scrollt niemand: Die laufenden Spiele müssen mit allen Spielern ganz zu sehen sein. */
  function fit() {
    const root = document.documentElement, games = main.querySelector('.live-games');
    root.style.fontSize = '';
    app.classList.remove('beside');
    if (!games) return;
    const card = games.firstChild;
    card.style.minHeight = '';
    // Nach der ersten Aufnahme kommt noch die Zeile „Zuletzt“ dazu, dann soll nichts umspringen
    const later = card.querySelector('.now') && !card.querySelector('.last') ? 45 : 0;
    const fits = () => games.getBoundingClientRect().bottom + window.scrollY + later + 6 <= window.innerHeight;
    if (fits()) return;
    if (app.classList.contains('one') && card.querySelector('.others') && window.innerWidth > window.innerHeight && window.innerWidth >= 704) app.classList.add('beside');
    const size = parseFloat(getComputedStyle(root).fontSize);
    for (let part = .95; !fits() && part > .5; part -= .05) root.style.fontSize = size * part + 'px';
    if (app.classList.contains('beside')) card.style.minHeight = window.innerHeight - window.scrollY - card.getBoundingClientRect().top - 12 + 'px';
  }

  async function load() {
    let wait = 3000;
    try {
      const data = await api('POST', 'watch', token ? { token, version, screen } : { version });
      if (!alive) return;
      net.textContent = '';
      if (data.app && program && data.app !== program) { location.reload(); return; } // neue Fassung auf dem Server
      program = data.app || program;
      if (!data.same) { version = data.version; draw(data); if (cheers) cheers.look(data.games, data.effects); }
      if (cheers) cheers.alive();
    } catch (e) {
      if (!alive) return;
      if (e.status === 404 && screen) { // weiter probieren, am Bildschirm sitzt niemand
        version = '';
        idle = true;
        main.replaceChildren(h('div', { class: 'champion' }, h('strong', {}, 'Kein Zugriff'), h('span', {}, e.message)));
        clearTimeout(timer);
        timer = setTimeout(load, 60000);
        return;
      }
      if (e.status === 404 && token) { leave(); gate('Zuschauen', h('p', {}, e.message), button('Zur Anmeldung', () => go('#'))); return; }
      net.textContent = 'Keine Verbindung';
      wait = 10000;
    }
    clearTimeout(timer);
    if (document.visibilityState === 'visible') timer = setTimeout(load, wait);
  }
  function gameCard(g, effects) {
    const game = new Darts.Game(g.mode, g.config, g.events);
    return h('article', { class: 'live-game' }, h('h2', {}, gameTitle(g)),
      game.over && h('div', { class: 'champion' }, h('strong', {}, game.players.size === 1 ? 'Geschafft' : outcome(g, game.winners)), h('span', {}, game.summary(game.players.get(game.winners[0])))),
      drawScores(game, effects));
  }
  function cupCard(t) {
    const p = Tournament.plan(t), many = p.boards.length > 0 && !p.done, next = p.ready.filter(m => !m.games.length && !(many && m.board)).slice(0, 4);
    const free = many ? p.boards.filter(b => b.match && !b.match.open) : []; // was gerade läuft, steht groß daneben
    return h('div', { class: 'live-cup' }, h('h2', { class: 'person' }, t.name), h('p', { class: 'quiet' }, cupText(t)), champion(t, p),
      free.length > 0 && h('section', {}, h('h2', {}, 'Gleich an den Scheiben'), h('ul', { class: 'boards' }, free.map(({ nr, match: m }) => h('li', {}, h('strong', {}, boardName(t, nr)),
        h('span', {}, `${cupName(t, m.a)} gegen ${cupName(t, m.b)}`, h('small', {}, m.name + (m.legs[0] + m.legs[1] ? `, Stand ${m.legs.join(' : ')}` : ''))))))),
      next.length > 0 && !(screen && many) && h('section', {}, h('h2', {}, many ? 'Danach' : 'Als Nächstes'), h('ul', { class: 'upnext' }, next.map(m => h('li', {}, h('span', {}, `${cupName(t, m.a)} gegen ${cupName(t, m.b)}`, h('small', {}, m.name + (m.board ? `, ${boardName(t, m.board)}` : ''))))))),
      planSections(t, p, m => h('div', { class: matchClass(m) }, matchSides(t, m))));
  }
  function draw({ games, tournaments, names, effects, recent = [] }) {
    players = Object.entries(names).map(([id, name]) => ({ id: +id, name }));
    if (screen) { // dort scrollt niemand: den Sieger nur zeigen, solange kein anderes Turnier läuft
      const open = tournaments.filter(t => !Tournament.plan(t).done);
      tournaments = open.length ? open : tournaments.filter(t => !t.old);
    }
    const lefts = [...main.querySelectorAll('.bracket')].map(b => b.scrollLeft), top = window.scrollY;
    idle = !games.length;
    app.className = base + (screen && idle ? ' idle' : '') + (games.length === 1 && !tournaments.length ? ' one' : games.length && tournaments.length ? ' split' : '');
    main.replaceChildren(...(games.length || tournaments.length ? [games.length ? h('div', { class: 'live-games' }, games.map(g => gameCard(g, effects))) : '', ...tournaments.map(cupCard)].filter(Boolean)
      : screen ? [pausePicture(recent)] : [h('div', { class: 'champion' }, h('strong', {}, 'Gerade läuft kein Spiel'), h('span', {}, 'Sobald eins beginnt, erscheint es hier von selbst.'))]));
    main.querySelectorAll('.bracket').forEach((b, i) => { b.scrollLeft = lefts[i] || 0; });
    main.dispatchEvent(new Event('drawn'));
    window.scrollTo(0, top);
  }
  load();
}

// ---------- Als App installieren ----------

const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const APPLE = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
let installPrompt = null; // Chrome, Edge und Samsung Internet bieten die Installation direkt an, Safari und Firefox nicht
window.addEventListener('beforeinstallprompt', ev => {
  ev.preventDefault();
  installPrompt = ev;
  document.dispatchEvent(new Event('installable'));
});
window.addEventListener('appinstalled', () => { installPrompt = null; document.querySelector('.hint')?.remove(); toast('Dartsboard ist installiert'); });

async function installApp() {
  if (installPrompt) {
    const offer = installPrompt;
    installPrompt = null; // lässt sich nur einmal verwenden
    await offer.prompt();
    return;
  }
  const steps = (...list) => h('ol', { class: 'steps' }, list.map(s => h('li', {}, s)));
  dialog('Als App installieren', ...(APPLE ? [
    steps('Diese Seite in Safari öffnen.', 'Auf „Teilen“ tippen, das Quadrat mit dem Pfeil nach oben. Je nach Version steckt es hinter den drei Punkten.', '„Zum Home-Bildschirm“ wählen und mit „Hinzufügen“ bestätigen.'),
    h('p', { class: 'quiet' }, 'Beim ersten Öffnen der App meldest du dich noch einmal an.'),
  ] : /Android/.test(navigator.userAgent) ? [
    steps('Das Menü des Browsers öffnen, meist die drei Punkte.', '„App installieren“ oder „Zum Startbildschirm hinzufügen“ wählen.', 'Bestätigen. Das Symbol liegt dann bei deinen Apps.'),
  ] : [
    steps('In Chrome oder Edge auf das Installieren-Symbol rechts in der Adresszeile klicken.', 'In Safari auf dem Mac im Menü „Ablage“ den Punkt „Zum Dock hinzufügen“ wählen.'),
    h('p', { class: 'quiet' }, 'Fehlt das Symbol, ist die App vielleicht schon installiert.'),
  ]));
}
/** Hinweis auf der Startseite, nur auf Handy und Tablet und nur bis zum Wegtippen. */
function installHint() {
  const box = h('div', { class: 'hint', hidden: true }, h('p', {}, 'Dartsboard gibt es auch als App für deinen Startbildschirm.'),
    button('Installieren', attempt(installApp), 'small primary'), button('Nicht mehr zeigen', () => { store.set('no-install-hint', true); box.remove(); }, 'small'));
  if (installed || store.get('no-install-hint', false) || !matchMedia('(pointer: coarse)').matches) return box;
  if (APPLE || installPrompt) box.hidden = false;
  else document.addEventListener('installable', () => { box.hidden = false; }, { once: true });
  return box;
}

// ---------- Start ----------

function route() {
  leave();
  leave = () => {};
  document.querySelectorAll('dialog').forEach(d => d.close());
  const [name, arg = ''] = location.hash.slice(1).split('/');
  if (name.startsWith('einladung=')) { viewInvite(name.slice(10)); return; }
  if (name.startsWith('tablet=')) { viewConnect(name.slice(7)); return; }
  if (name.startsWith('anfrage=')) { viewRequest(name.slice(8)); return; }
  if (name.startsWith('verein=')) { viewVisit(name.slice(7)); return; }
  if (name.startsWith('zuschauen=')) { viewWatch(name.slice(10)); return; }
  if (name.startsWith('bildschirm=')) { viewWatch(name.slice(11), true); return; }
  if (!user) { viewLogin(); return; }
  window.scrollTo(0, 0);
  const id = /^\d+$/.test(arg) && +arg;
  if (user.viewer && ['', 'neu', 'spiel', 'turnier-neu'].includes(name)) { viewWatch(); return; }
  if (user.tablet && ['', 'turnier-neu', 'konto', 'farben', 'verwaltung'].includes(name)) { viewTablet(); return; }
  if (name === 'neu' && can('games')) viewSetup(arg);
  else if (name === 'turnier-neu' && !can('tournaments')) viewTournaments();
  else if (name === 'verwaltung') viewAdmin(arg);
  else if (name === 'spiel' && id) viewGame(+id);
  else if (name === 'auswertung' && id) viewReport(id);
  else if (name === 'turnier' && id) viewTournament(id);
  else if (name === 'scheibe' && id) viewBoard(id);
  else ({ turniere: viewTournaments, 'turnier-neu': viewTournamentSetup, farben: viewColors, verlauf: viewHistory, statistik: viewStats, spieler: viewPlayers, konto: viewAccount }[name] || viewHome)();
}
let offline = false;
async function start() {
  let colors, icon;
  try { ({ user, players = [], colors, icon, club = null, app: program = '' } = await api('GET', 'state')); offline = false; } catch (e) {
    offline = true;
    gate('Keine Verbindung', h('p', {}, 'Der Server antwortet gerade nicht. Offene Würfe bleiben auf diesem Gerät gespeichert.'), button('Noch einmal versuchen', start, 'primary'));
    if (location.hash.startsWith('#bildschirm=')) setTimeout(start, 10000); // dort drückt niemand auf den Knopf
    return;
  }
  Theme.colors(colors);
  updateAppIcon(icon);
  tabletAwake();
  route();
}
window.addEventListener('hashchange', route);
window.addEventListener('online', () => { if (offline) start(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {}); // geht nur über https, sonst läuft die Seite ohne
start();
