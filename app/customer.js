// Customer side: one page with the bouquet journey, QR, special dates and a profile drawer.
const LANGS = { en: 'English', hi: 'हिंदी', mr: 'मराठी' };
const KEY = 'fb_';
const store = {
  get: k => localStorage.getItem(KEY + k),
  set: (k, v) => localStorage.setItem(KEY + k, v),
  del: k => localStorage.removeItem(KEY + k)
};
let T = {}, lang = store.get('lang'), token = store.get('token'), me = null;
let live = null, poll = null, refreshing = false;
const app = $('#app');
const started = Date.now();

const t = (key, vars = {}) => (T[key] || key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
const locale = () => ({ en: 'en-IN', hi: 'hi-IN', mr: 'mr-IN' })[lang];
const initials = name => name.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const wait = ms => new Promise(r => setTimeout(r, ms));

function fail(e) {
  if (e.message === 'logged_out') return signOut();
  toast(T['err_' + e.message] || t('err_generic'));
}

// The loader stays long enough to be seen, but never more than a moment.
function hideSplash() {
  const s = $('#splash');
  if (!s || s.classList.contains('gone')) return;
  setTimeout(() => { s.classList.add('gone'); setTimeout(() => s.remove(), 500); }, Math.max(0, 350 - (Date.now() - started)));
}

// Load a language on this phone (and remember it).
async function setLang(code) {
  lang = code; store.set('lang', code);
  T = await (await fetch(`/i18n/${code}.json`)).json();
  document.documentElement.lang = code;
}
// The person chose a language: also save it on their account (now, or right after they log in).
// The first-visit choice does not count as a change, so a new phone picks up the account's language.
async function chooseLang(code, change = true) {
  await setLang(code);
  if (token) rpc('c_set_lang', { p_token: token, p_lang: code }).catch(() => {});
  else if (change) store.set('lang_pending', '1');
}
offlineText = () => t(me ? 'offline_card' : 'err_offline');

// ---------- Sounds (made in the browser, no files) ----------
let ac = null;
function audio() {
  ac ||= new (window.AudioContext || window.webkitAudioContext)();
  if (ac.state === 'suspended') ac.resume();
  return ac;
}
document.addEventListener('pointerdown', () => { try { audio(); } catch {} });

function tone(from, to, start, length, type = 'sine', volume = .18) {
  if (store.get('mute')) return;
  try {
    const c = audio(), o = c.createOscillator(), g = c.createGain(), at = c.currentTime + start;
    o.type = type;
    o.frequency.setValueAtTime(from, at);
    o.frequency.exponentialRampToValueAtTime(to, at + length);
    g.gain.setValueAtTime(.001, at);
    g.gain.exponentialRampToValueAtTime(volume, at + .02);
    g.gain.exponentialRampToValueAtTime(.001, at + length);
    o.connect(g).connect(c.destination);
    o.start(at); o.stop(at + length);
  } catch {}
}
const popSound = () => { tone(280, 900, 0, .16, 'sine', .3); tone(1320, 1320, .12, .25, 'triangle', .1); tone(1760, 1760, .2, .3, 'sine', .07); };
const tickSound = i => tone(500 + i * 120, 700 + i * 120, 0, .08, 'triangle', .08);
function giftSound() {
  [523, 659, 784, 1047].forEach((f, i) => tone(f, f, i * .12, .45, 'triangle', .2));
  [1047, 1319, 1568].forEach(f => tone(f, f, .52, 1.3, 'sine', .11));
  [2093, 2637, 3136, 2349, 2794].forEach((f, i) => tone(f, f, .65 + i * .09, .25, 'sine', .05));
}

// ---------- Screens and overlays ----------
function overlay(cls, ...nodes) {
  closeOverlay();
  document.body.append(h('div', { class: 'overlay ' + cls, id: 'overlay' }, ...nodes));
  hideSplash();
}
function closeOverlay() { $('#overlay')?.remove(); }
const sheet = (...nodes) => overlay('sheetbg', h('div', { class: 'sheet' }, ...nodes));
const logo = (cls = '') => h('img', { class: 'logo ' + cls, src: '/logo.svg', alt: 'Demo Flower Shop' });

function show(...nodes) {
  closeOverlay();
  app.className = 'auth enter';
  app.replaceChildren(...nodes);
  hideSplash(); window.scrollTo(0, 0);
}

// Shown by itself only on the very first visit; the globe opens it any time.
function pickLanguage() {
  const firstVisit = !store.get('lang');
  overlay('', logo('big'), h('p', { class: 'soft' }, 'Choose your language · भाषा चुनें · भाषा निवडा'),
    ...Object.entries(LANGS).map(([code, label]) => h('button', { class: 'lang', lang: code,
      onclick: async () => {
        try { await chooseLang(code, !firstVisit); } catch (e) { return fail(e); }
        closeOverlay();
        if (me) home(undefined, true); else start();
      } }, label, icon('arrow'))));
}

function howItWorks() {
  const cards = [[icon('qr'), t('how1')], [icon('plus'), t('how2')], [icon('gift'), t('how3')]];
  const dots = h('div', { class: 'dots' }, cards.map((_, i) => h('i', { class: i ? '' : 'on' })));
  const swipe = h('div', { class: 'swipe' }, cards.map(([pic, text]) => h('div', {}, h('div', { class: 'orb' }, pic), h('h2', {}, text))));
  const page = () => Math.round(swipe.scrollLeft / swipe.clientWidth);
  const done = () => { store.set('seen_how', '1'); closeOverlay(); };
  const next = h('button', { class: 'wide', onclick: () => page() >= 2 ? done() : swipe.scrollTo({ left: (page() + 1) * swipe.clientWidth, behavior: 'smooth' }) }, t('next'));
  swipe.addEventListener('scroll', () => {
    [...dots.children].forEach((d, i) => d.className = i === page() ? 'on' : '');
    next.textContent = page() >= 2 ? t('got_it') : t('next');
  });
  overlay('', h('h3', { class: 'soft' }, t('how_title')), swipe, dots, next, h('button', { class: 'ghost wide', onclick: done }, t('close')));
}

// ---------- Login, sign up, PIN ----------
const field = (label, attrs) => [h('label', { for: attrs.id }, label), h('input', attrs)];
const phoneField = () => field(t('phone'), { id: 'phone', type: 'tel', inputmode: 'numeric', autocomplete: 'tel', required: true, maxlength: 14, oninput: e => { e.target.value = e.target.value.replace(/[^\d+ ]/g, ''); } });
const pinField = (label = t('pin'), id = 'pin', digits = '{6}') => field(label, { id, type: 'password', inputmode: 'numeric', pattern: '[0-9]' + digits, maxlength: 6, required: true, autocomplete: 'off', oninput: e => { e.target.value = e.target.value.replace(/\D/g, ''); } });
const consentBox = () => h('label', { class: 'check' }, h('input', { id: 'consent', type: 'checkbox' }), h('span', {}, t('consent')));

function form(title, fields, button, onSubmit) {
  return h('form', { class: 'card', onsubmit: async e => {
    e.preventDefault();
    const btn = e.submitter; btn.disabled = true;
    const values = Object.fromEntries([...e.target.querySelectorAll('input')].map(i => [i.id, i.type === 'checkbox' ? i.checked : i.value]));
    try { await onSubmit(values); } catch (err) { fail(err); }
    btn.disabled = false;
  } }, h('h2', {}, title), fields, h('button', { class: 'wide' }, button));
}

// A shop photo if app/photos/N.jpg exists, otherwise a drawn flower.
const arch = n => h('div', { class: 'arch' }, art(n), h('img', { src: `/photos/${n}.jpg`, alt: '', onerror: e => e.target.remove() }));
const header = () => h('div', { class: 'authhead' },
  h('button', { class: 'round ghost back', type: 'button', 'aria-label': 'Back', onclick: () => guestHome() }, '‹'),
  h('button', { class: 'round ghost corner', type: 'button', 'aria-label': 'Language', onclick: pickLanguage }, icon('globe')),
  logo('big'), h('h1', { class: 'tagline' }, t('tagline')), h('div', { class: 'arches' }, arch(1), arch(2), arch(3)));

function signedIn(result) { token = result.token; store.set('token', token); return refresh(); }

function loginScreen() {
  show(header(),
    form(t('login'), [phoneField(), pinField(t('pin'), 'pin', '{4,6}')], t('login'),
      async v => signedIn(await rpc('c_login', { p_phone: v.phone, p_pin: v.pin }))),
    h('button', { class: 'ghost wide', type: 'button', onclick: signupScreen }, t('new_here')),
    h('button', { class: 'link wide', type: 'button', onclick: () => openLink(CONFIG.whatsapp &&
      `https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(t('forgot_msg', { phone: $('#phone').value }))}`) }, t('forgot')));
}

function signupScreen() {
  show(header(),
    form(t('signup'), [field(t('name'), { id: 'name', required: true, maxlength: 60, autocomplete: 'name' }), phoneField(), pinField(t('choose_pin')),
      h('p', { class: 'soft' }, t('pin_note')), consentBox()], t('signup'),
      async v => signedIn(await rpc('c_signup', { p_name: v.name, p_phone: v.phone, p_pin: v.pin, p_consent: v.consent, p_lang: lang }))),
    h('button', { class: 'ghost wide', onclick: loginScreen }, t('have_account')));
}

function setupScreen(code) {
  show(header(),
    form(t('set_pin'), [pinField(t('choose_pin')), h('p', { class: 'soft' }, t('pin_note')), consentBox()], t('save'), async v => {
      const result = await rpc('c_setup', { p_setup: code, p_pin: v.pin, p_consent: v.consent, p_lang: lang });
      history.replaceState(null, '', '/');
      await signedIn(result);
    }),
    h('button', { class: 'ghost wide', onclick: () => { history.replaceState(null, '', '/'); start(); } }, t('login')));
}

function changePinScreen() {
  show(header(), form(t('set_pin'), [pinField(t('choose_pin')), h('p', { class: 'soft' }, t('pin_note'))], t('save'), async v => {
    await rpc('c_change_pin', { p_token: token, p_pin: v.pin });
    await refresh();
  }));
}

async function signOutEverywhere() {
  if (!confirm(t('logout_all_q'))) return;
  try { await rpc('c_logout_all', { p_token: token }); closeOverlay(); token = null; signOut(); } catch (e) { fail(e); }
}

function signOut() {
  if (token) rpc('c_logout', { p_token: token }).catch(() => {});
  token = me = null; store.del('token'); store.del('me');
  stopLive();
  guestHome();
}

// ---------- Drawings ----------
const NS = 'http://www.w3.org/2000/svg';
function s(tag, attrs, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) k === 'style' ? el.style.cssText = v : el.setAttribute(k, v);
  el.append(...kids);
  return el;
}
const COLORS = [['#e6407a', '#c2105a'], ['#ff8787', '#e03131'], ['#f783ac', '#d6336c'], ['#ffa94d', '#f76707'], ['#c9559a', '#8a1c62'], ['#ffb3c1', '#f06595']];
const ring = (n, color, dist, rx, ry, turn = 0) => [...Array(n)].map((_, i) =>
  s('ellipse', { cx: 0, cy: -dist, rx, ry, fill: color, transform: `rotate(${turn + i * 360 / n})` }));

function flower(i) {
  const [light, dark] = COLORS[i % COLORS.length];
  return s('g', { class: 'bloom' }, ...ring(7, dark, 20, 14, 19), ...ring(6, light, 12, 11, 15, 25),
    s('circle', { r: 11, fill: '#ffd76a' }), s('circle', { r: 5, fill: '#e9a63a' }));
}
const art = (i = 0) => s('svg', { viewBox: '-44 -44 88 88', class: 'art' }, flower(i));
const leaf = (x, y, turn) => s('path', { d: 'M0 0C18-26 52-24 66 0C48 22 16 20 0 0Z', fill: '#4f9a6b', transform: `translate(${x} ${y}) rotate(${turn})` });

// One small bouquet. Its parts carry class names so CSS can "make" it step by step.
function miniBouquet(i) {
  const head = (x, y, c, k) => s('g', { transform: `translate(${x} ${y}) scale(.56)` }, s('g', { class: 'p-flower', style: `--d:${.35 + k * .16}s` }, flower(c)));
  return s('svg', { viewBox: '0 0 100 118', class: 'mini' },
    ...[[28, 40], [72, 40], [50, 24]].map(([x, y]) => s('path', { class: 'p-stem', pathLength: 1, d: `M${x} ${y}Q50 70 50 104`, stroke: '#2f8a55', 'stroke-width': 4, fill: 'none' })),
    s('g', { class: 'p-leaf' }, leaf(46, 72, 205), leaf(54, 72, -25)),
    head(28, 40, i, 0), head(72, 40, i + 2, 1), head(50, 24, i + 4, 2),
    s('g', { class: 'p-wrap' }, s('path', { d: 'M20 58L50 76L80 58L60 112H40Z', fill: '#f7d9c4' }), s('path', { d: 'M20 58L50 76L44 112H40Z', fill: '#eec6aa' })),
    s('g', { class: 'p-bow' }, s('path', { d: 'M50 88C34 76 30 100 50 91C70 100 66 76 50 88M48 92L42 108M52 92L58 108', stroke: '#c2105a', 'stroke-width': 3.5, fill: '#e6407a', 'stroke-linecap': 'round' })));
}

// The very big gift bouquet. `filled` flowers are in colour, the rest wait.
function grandBouquet(filled, tied) {
  const total = 14;
  const where = [...Array(total)].map((_, i) => {
    const r = 29 * Math.sqrt(i + .35), a = i * 2.399 - 1.6;
    return [150 + r * Math.cos(a), 108 + r * Math.sin(a) * .76];
  });
  const svg = s('svg', { class: 'bouquet' + (tied ? ' tied' : ''), viewBox: '0 0 300 300', role: 'img', 'aria-label': t('gift_title') },
    s('circle', { cx: 150, cy: 128, r: 126, fill: '#fde8ef' }),
    leaf(95, 175, 200), leaf(205, 175, -20), leaf(85, 125, 232), leaf(215, 125, -52), leaf(150, 70, -90),
    ...where.map(([x, y]) => s('path', { d: `M${x} ${y}Q150 180 150 245`, stroke: '#2f8a55', 'stroke-width': 3.5, fill: 'none' })),
    s('path', { d: 'M48 152L150 208L252 152L174 292H126Z', fill: '#efcdb4' }));
  where.map((p, i) => [p, i]).sort((a, b) => (a[1] >= filled) - (b[1] >= filled) || a[0][1] - b[0][1]).forEach(([[x, y], i]) => {
    svg.append(s('g', { transform: `translate(${x} ${y}) scale(.74)` },
      s('g', { class: i < filled ? 'grow-in' : 'waiting', style: `--i:${i}` }, flower(i))));
  });
  svg.append(s('path', { d: 'M64 174Q112 196 150 236Q138 270 126 292Z', fill: '#f9e3d1' }),
    s('path', { d: 'M236 174Q188 196 150 236Q162 270 174 292Z', fill: '#f5d8c1' }),
    s('path', { d: 'M118 246H182L174 266H126Z', fill: '#c2105a' }),
    s('g', { class: 'ribbon' }, s('path', { d: 'M150 254C108 222 96 284 150 262C204 284 192 222 150 254M144 262L122 298M156 262L178 298', stroke: '#c2105a', 'stroke-width': 8, fill: '#e6407a', 'stroke-linecap': 'round' })));
  return svg;
}

function confetti(n = 70) {
  for (let i = 0; i < n; i++) {
    const p = h('i', { class: 'petal', style: `left:${Math.random() * 100}vw;background:${COLORS[i % 6][i % 2]};--x:${Math.random() * 180 - 90}px;animation-delay:${Math.random()}s` });
    document.body.append(p);
    setTimeout(() => p.remove(), 4200);
  }
}

// ---------- "A bouquet is being made" ----------
// Browsers only allow sound after a tap, so ask for one if there hasn't been any.
function celebrate(news) {
  if (!news.fresh && !news.unlocked) return;
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) {
    overlay('blur', h('div', { class: 'giftbox shake' }, icon('gift', 90)), h('h2', {}, t('new_one')),
      h('button', { class: 'wide', onclick: () => { closeOverlay(); party(news); } }, t('tap_open')));
  } else party(news);
}

// The bouquet is made over the blurred page, then glides into its place on the progress line.
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const stop = i => document.querySelectorAll('.track .node')[i];   // looked up each time: the page may redraw

function fill(i, done) {
  const node = stop(i);
  if (!node) return;
  node.style.animation = 'none';
  node.className = 'node' + (done ? ' done' : '');
  node.replaceChildren(done ? miniBouquet(i) : h('span', {}, String(i + 1)));
}

function pointTo(i) {
  const node = stop(i), track = $('.track');
  if (!node || !track) return;
  const arrow = $('.arrow') || track.appendChild(h('div', { class: 'arrow' }, icon('down', 26)));
  arrow.style.left = node.offsetLeft + node.offsetWidth / 2 + 'px';
}

// Make `art` in the middle of the screen, then shrink it into the node.
async function makeAndFly(art, i, text) {
  const piece = h('div', { class: 'build' }, art), say = h('p', { class: 'say', 'aria-live': 'polite' }, t('making'));
  const layer = h('div', { class: 'partylayer', id: 'party', onclick: () => layer.remove() }, piece, say);
  document.body.append(layer);
  [0, 1, 2].forEach(k => setTimeout(() => layer.isConnected && tickSound(k), 450 + k * 160));
  await wait(calm() ? 300 : 1600);
  if (!layer.isConnected) return false;
  say.textContent = text;
  piece.classList.add('popped');
  popSound(); navigator.vibrate?.(60);
  await wait(calm() ? 500 : 1000);
  const node = stop(i);
  if (!layer.isConnected || !node) { layer.remove(); return false; }
  const from = piece.getBoundingClientRect(), to = node.getBoundingClientRect(), ms = calm() ? 1 : 1000;
  layer.classList.add('clear');
  piece.classList.remove('popped');
  piece.animate([{ transform: 'none' }, {
    transform: `translate(${to.left + to.width / 2 - from.left - from.width / 2}px, ${to.top + to.height / 2 - from.top - from.height / 2}px) scale(${to.width / from.width})`
  }], { duration: ms, easing: 'cubic-bezier(.6,0,.2,1)', fill: 'forwards' });
  await wait(ms);
  layer.remove();
  return true;
}

function land(i) {
  popSound();
  stop(i)?.animate([{ transform: 'scale(1.9)' }, { transform: 'scale(.9)' }, { transform: 'scale(1)' }], { duration: calm() ? 1 : 500, easing: 'ease-out' });
}

let partying = false;
async function party(news) {
  if (partying || !$('.journey')) return;
  if (!$('.track')) $('.journey').replaceWith(journey({ track: true }));   // the ready state has no progress line
  partying = true;
  $('.journey').classList.add('seen');
  $('.journey').scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' });

  // Start from how the line looked before these bouquets.
  const upto = news.unlocked ? me.needed : me.stamps;
  const first = news.unlocked ? me.needed - Math.max(1, news.fresh) : upto - news.fresh;
  for (let i = 0; i < me.needed; i++) fill(i, i < first);
  await wait(700);

  let ok = true;
  for (let i = first; i < upto && ok; i++) {
    pointTo(i);
    await wait(700);
    ok = await makeAndFly(miniBouquet(i), i, t('added', { n: i + 1, total: me.needed }));
    if (ok) { fill(i, true); land(i); await wait(500); }
  }
  if (ok && news.unlocked) {
    pointTo(me.needed);
    await wait(900);
    giftSound(); confetti(); navigator.vibrate?.([80, 60, 80, 60, 200]);
    ok = await makeAndFly(grandBouquet(14, true), me.needed, t('unlocked'));
    if (ok) { land(me.needed); await wait(1200); }
  } else if (ok && upto < me.needed) {
    pointTo(upto);          // "this one is next"
    await wait(2600);
  }
  partying = false;
  $('.arrow')?.remove();
  if (me) home();           // back to the true, current card
}

// ---------- Small things ----------
const maskPhone = p => p.slice(0, 2) + 'xxxxxx' + p.slice(-2);
const whatsappButton = fn => h('button', { class: 'round wa', 'aria-label': t('order_btn'), onclick: fn }, icon('chat'));
const globeButton = () => h('button', { class: 'round ghost', 'aria-label': 'Language', onclick: pickLanguage }, icon('globe'));

// How to put the app on the home screen.
let installPrompt = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; });
function installGuide() {
  const apple = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  sheet(h('div', { class: 'card' }, h('h2', {}, t('install_title')),
      h('ol', { class: 'steps' }, (apple ? ['install_ios1', 'install_ios2', 'install_ios3'] : ['install_and1', 'install_and2', 'install_and3']).map(k => h('li', {}, t(k)))),
      installPrompt ? h('button', { class: 'wide', onclick: async () => { await installPrompt.prompt(); installPrompt = null; closeOverlay(); } }, t('install_now')) : null),
    h('button', { class: 'ghost wide', onclick: closeOverlay }, t('close')));
}

// ---------- QR ----------
let qrLib = null;
async function qrImage() {
  qrLib ||= loadScript('/vendor/qrcode.js').catch(e => { qrLib = null; throw e; });
  await qrLib;
  const qr = qrcode(0, 'M'); qr.addData(me.qr); qr.make();
  return qr.createDataURL(10, 0);
}

// Keep the phone awake while the QR is being shown.
let wake = null;
async function keepAwake(on) {
  try {
    if (on) wake = await navigator.wakeLock?.request('screen');
    else { await wake?.release(); wake = null; }
  } catch {}
}

// A white screen is the brightest a web page can make, and easiest for the camera.
async function showQR() {
  let src;
  try { src = await qrImage(); } catch (e) { return fail(e); }
  overlay('qrscreen', h('h2', {}, t('show_counter')),
    h('div', { class: 'qrbox' }, h('img', { src, alt: 'QR' })),
    h('h2', {}, me.name), h('p', { class: 'idline' }, `${t('id_label')}: `, h('b', {}, me.code)), h('p', {}, maskPhone(me.phone)),
    h('button', { class: 'wide', onclick: () => { closeOverlay(); stopPoll(); keepAwake(false); } }, t('close')));
  keepAwake(true);
  startPoll();
}

// While the QR is on screen, also check every few seconds in case the live link drops.
function startPoll() { stopPoll(); poll = setInterval(() => refresh(), 4000); }
function stopPoll() { clearInterval(poll); poll = null; }

async function startLive() {
  if (live || !me?.live) return;
  live = 'starting';
  try {
    await loadScript('/vendor/supabase.js');
    live = supabase.createClient(CONFIG.url, CONFIG.key, { auth: { persistSession: false } });
    live.channel('card:' + me.live).on('broadcast', { event: 'changed' }, () => refresh()).subscribe();
  } catch { live = null; }
}
function stopLive() { stopPoll(); live?.removeAllChannels?.(); live = null; }

// Compare with what this phone showed last time, so missed stamps still animate.
function whatsNew(card) {
  const old = JSON.parse(store.get('me') || 'null');
  store.set('me', JSON.stringify(card));
  if (!old || old.id !== card.id) return { fresh: 0, unlocked: false };
  const seen = new Set(old.rewards.map(r => r.id));
  const now = new Set(card.rewards.map(r => r.id));
  if (old.rewards.some(r => !now.has(r.id))) toast(t('claimed'));   // free bouquet taken, new cycle
  return {
    unlocked: card.rewards.some(r => !seen.has(r.id)),
    fresh: Math.max(0, Math.min(card.stamps, card.total_stamps - old.total_stamps))
  };
}

// ---------- Special dates ----------
const DAY = 86400000;
function when(o) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const y = today.getFullYear(), thisMonth = today.getMonth() + 1;
  if (!o.day) {   // only the month is known
    if (o.month === thisMonth) return { mood: 'soon', left: 0, text: t('occ_month', { name: o.label }) };
    const left = ((o.month - thisMonth + 12) % 12) * 30;
    return { mood: (thisMonth - o.month + 12) % 12 === 1 ? 'passed' : '', left, text: (thisMonth - o.month + 12) % 12 === 1 ? t('occ_passed', { name: o.label }) : t('occ_later', { n: left }) };
  }
  const on = yr => new Date(yr, o.month - 1, o.day);
  const days = d => Math.round((d - today) / DAY);
  const next = days(on(y)) >= 0 ? on(y) : on(y + 1);
  const passed = [on(y), on(y - 1)].some(d => days(d) < 0 && days(d) >= -14);
  const left = days(next);
  if (left === 0) return { mood: 'today', left, text: t('occ_today', { name: o.label }) };
  if (left <= 7 || (next.getMonth() === today.getMonth() && next.getFullYear() === y))
    return { mood: 'soon', left, text: t(left === 1 ? 'occ_tomorrow' : 'occ_soon', { name: o.label, n: left }) };
  if (passed) return { mood: 'passed', left, text: t('occ_passed', { name: o.label }) };
  return { mood: '', left, text: t('occ_later', { n: left }) };
}

const WHO = ['mom', 'dad', 'wife', 'husband', 'self', 'parents', 'son', 'daughter', 'brother', 'sister', 'friend', 'other'];
const occTitle = o => o.who && o.who !== 'other' ? `${t(o.kind)} · ${t('who_' + o.who)}` : t(o.kind);
const monthName = (m, style = 'long') => new Date(2024, m - 1, 1).toLocaleDateString(locale(), { month: style });
const dateText = o => [o.day, monthName(o.month, 'short'), o.year].filter(Boolean).join(' ');
const digitsOnly = e => { e.target.value = e.target.value.replace(/\D/g, ''); };

// A small calendar: move by month, tap a day (or keep only the month). The year is optional.
function calendar(o = {}) {
  // day: a number, null for "only the month", undefined until they choose
  let month = o.month || new Date().getMonth() + 1, day = o.month ? o.day ?? null : undefined;
  const year = h('input', { type: 'tel', inputmode: 'numeric', pattern: '[0-9]{4}', maxlength: 4, value: o.year, placeholder: t('year_optional'), oninput: e => { digitsOnly(e); draw(); } });
  const box = h('div', { class: 'calendar' });
  const step = n => { month = (month - 1 + n + 12) % 12 + 1; draw(); };
  function draw() {
    const y = year.value.length === 4 ? Number(year.value) : null;
    const length = new Date(y || 2024, month, 0).getDate();
    if (day > length) day = length;
    const blanks = y ? new Date(y, month - 1, 1).getDay() : 0;
    box.replaceChildren(
      h('div', { class: 'row between' }, h('button', { type: 'button', class: 'round ghost', 'aria-label': 'Previous month', onclick: () => step(-1) }, '‹'),
        h('select', { 'aria-label': t('month'), onchange: e => { month = Number(e.target.value); draw(); } }, [...Array(12)].map((_, i) => h('option', { value: i + 1, selected: month === i + 1 }, monthName(i + 1)))),
        h('button', { type: 'button', class: 'round ghost', 'aria-label': 'Next month', onclick: () => step(1) }, '›')),
      h('div', { class: 'days' }, [...Array(blanks)].map(() => h('span', {})), [...Array(length)].map((_, i) =>
        h('button', { type: 'button', class: day === i + 1 ? 'on' : '', onclick: () => { day = i + 1; draw(); } }, String(i + 1)))),
      h('button', { type: 'button', class: day === null ? 'wide' : 'ghost wide', onclick: () => { day = null; draw(); } }, `${t('only_month')}: ${monthName(month)}`));
  }
  draw();
  return { node: h('div', {}, box, h('label', {}, t('year_optional')), year), value: () => ({ day, month, year: year.value.length === 4 ? Number(year.value) : null }) };
}

// "Whose" + "which occasion" + the calendar.
function dateFields(o = {}) {
  const who = h('select', { 'aria-label': t('whose') }, WHO.map(k => h('option', { value: k, selected: (o.who || 'mom') === k }, t('who_' + k))));
  const kind = h('select', { 'aria-label': t('type') }, ['birthday', 'anniversary', 'other'].map(k => h('option', { value: k, selected: o.kind === k }, t(k))));
  const cal = calendar(o);
  return { nodes: [h('label', {}, t('whose')), who, h('label', {}, t('type')), kind, cal.node], value: () => ({ who: who.value, kind: kind.value, ...cal.value() }) };
}

function occasionForm(o = {}) {
  const f = dateFields(o);
  sheet(form(t('occasion'), f.nodes, t('save'), async () => {
    const v = f.value();
    if (v.day === undefined) return toast(t('pick_date'));
    await rpc('c_save_occasion', { p_token: token, p_id: o.id || null, p_kind: v.kind, p_who: v.who, p_day: v.day, p_month: v.month, p_year: v.year });
    closeOverlay(); popSound(); await refresh();
  }), h('button', { class: 'ghost wide', onclick: closeOverlay }, t('close')));
}

// Join the loyalty programme: at least one special date, "+1" for more.
function joinSheet(dates = []) {
  const f = dateFields();
  const add = () => { const v = f.value(); if (v.day === undefined) return toast(t('pick_date')); dates.push(v); popSound(); joinSheet(dates); };
  const join = h('button', { class: 'wide', onclick: async () => {
    const v = f.value(), all = v.day === undefined ? dates : [...dates, v];
    if (!all.length) return toast(t('pick_date'));
    join.disabled = true;
    try {
      await rpc('c_join', { p_token: token, p_dates: all });
      closeOverlay(); giftSound(); confetti(40); toast(t('joined')); await refresh();
    } catch (e) { fail(e); join.disabled = false; }
  } }, t('join_btn'));
  sheet(h('div', { class: 'card' }, h('h2', {}, t('join_title')), h('p', { class: 'soft' }, t('join_text')),
      h('div', { class: 'chips' }, dates.map((d, i) => h('button', { type: 'button', class: 'picked', onclick: () => { dates.splice(i, 1); joinSheet(dates); } }, `${occTitle(d)} · ${dateText(d)} ✕`))),
      f.nodes, h('button', { type: 'button', class: 'ghost wide', onclick: add }, '+1 ' + t('add_another')), join),
    h('button', { class: 'link wide', onclick: closeOverlay }, t('close')));
}

async function removeOccasion(o) {
  if (!confirm(t('delete_q', { name: o.label }))) return;
  try { await rpc('c_delete_occasion', { p_token: token, p_id: o.id }); await refresh(); } catch (e) { fail(e); }
}

// ---------- Shop links ----------
function openLink(url) {
  if (!url) return toast(t('coming_soon'));
  window.open(url, '_blank', 'noopener');
}
const orderOnWhatsApp = () => openLink(CONFIG.whatsapp && `https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(t('order_msg', { name: me.name, id: me.code }))}`);

// ---------- Profile drawer (left side) ----------
function profile() {
  const link = (name, text, fn) => h('button', { class: 'item', onclick: fn }, h('div', { class: 'badge' }, icon(name)), h('span', { class: 'grow' }, text), icon('arrow', 18));
  const stat = (n, label) => h('div', {}, h('b', {}, String(n)), h('span', {}, label));
  overlay('drawerbg', h('aside', { class: 'drawer' },
    h('div', { class: 'drawerhead' }, h('button', { class: 'round glass corner', 'aria-label': t('close'), onclick: closeOverlay }, '✕'),
      h('div', { class: 'avatar big' }, initials(me.name)), h('h2', {}, me.name), h('p', {}, me.phone), h('p', { class: 'idline' }, `${t('id_label')}: `, h('b', {}, me.code))),
    h('div', { class: 'stats' }, stat(me.lifetime, t('stat_bouquets')), stat(`${me.stamps}/${me.needed}`, t('stat_card')), stat(me.rewards.length, t('stat_gifts'))),
    h('div', { class: 'chips center' }, Object.entries(LANGS).map(([code, label]) => h('button', { class: code === lang ? '' : 'ghost',
      onclick: async () => { await chooseLang(code).catch(fail); home(undefined, true); profile(); } }, label))),
    link('qr', t('show_qr'), showQR),
    link('bell', store.get('mute') ? t('sound_off') : t('sound_on'), () => { store.get('mute') ? store.del('mute') : store.set('mute', '1'); popSound(); profile(); }),
    link('help', t('how_title'), howItWorks),
    link('plus', t('install_title'), installGuide),
    link('logout', t('logout'), () => { closeOverlay(); signOut(); }),
    link('phone', t('logout_all'), signOutEverywhere)));
  $('#overlay').addEventListener('click', e => { if (e.target.id === 'overlay') closeOverlay(); });
}

// ---------- The one page ----------
const watcher = new IntersectionObserver(list => list.forEach(e => { if (e.isIntersecting) { e.target.classList.add('seen'); watcher.unobserve(e.target); } }), { threshold: .12 });

// The card is in exactly one state: collecting, gift ready, or a new cycle just started.
const cardState = () => me.rewards.length ? 'ready' : me.stamps === 0 && me.lifetime > 0 ? 'new' : 'progress';

function journey(opts = {}) {
  const state = cardState(), ready = state === 'ready', filled = ready ? me.needed : me.stamps, left = me.needed - filled;
  const qr = h('img', { alt: '' });
  qrImage().then(src => qr.src = src).catch(() => {});
  // The place card: the free bouquet, waiting (grey) or ready (red).
  const placecard = h('div', { class: 'placecard' + (ready ? ' ready' : '') }, h('div', { class: 'stub' }, icon('gift', 34)),
    h('div', {}, h('h2', {}, t('placecard_title')), h('p', {}, ready ? t('placecard_ready') : t('placecard_locked'))));
  const showTrack = !ready || opts.track;
  return h('section', { class: 'card journey reveal' },
    h('div', { class: 'row between' },
      h('div', { class: 'grow' }, h('h2', {}, t(state === 'new' ? 'new_cycle' : 'journey')), state === 'new' ? h('p', { class: 'soft' }, t('new_cycle_sub')) : null),
      h('button', { class: 'qrchip', onclick: showQR, 'aria-label': t('show_qr') }, qr, h('span', {}, t('tap_enlarge')))),
    placecard,
    h('p', { class: 'remaining' + (ready ? ' done' : '') }, ready ? t('collected_all', { n: me.needed }) : t(left === 1 ? 'remaining_one' : 'remaining', { n: left })),
    showTrack ? h('div', { class: 'track', style: `--p:${Math.min(1, filled / me.needed)}` }, h('div', { class: 'line' }),
      [...Array(me.needed)].map((_, i) => h('div', { class: 'node' + (i < filled ? ' done' : i === filled ? ' next' : ''), style: `--i:${i}` },
        i < filled ? miniBouquet(i) : h('span', {}, String(i + 1)))),
      h('div', { class: 'node gift' + (ready ? ' done' : ''), style: `--i:${me.needed}` }, icon('gift', 28))) : null,
    h('div', { class: 'row between soft idrow' }, h('span', {}, `${t('id_label')}: `, h('b', {}, me.code)), h('span', {}, maskPhone(me.phone))));
}

function giftCard() {
  const ready = cardState() === 'ready', left = me.needed - me.stamps;
  return h('section', { class: 'card gifting center reveal' },
    h('span', { class: 'tag' }, t('gift_tag')),
    h('h2', {}, ready ? t('gift_ready') : t('gift_title')),
    grandBouquet(ready ? 14 : Math.round(14 * me.stamps / me.needed), ready),
    h('p', { class: 'soft' }, ready ? t('next_free') : t(left === 1 ? 'gift_locked_one' : 'gift_locked', { n: left })));
}

// When bouquets were bought: dates and counts only, never prices.
function history() {
  const when = d => new Date(d).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' });
  return h('section', { class: 'card reveal' }, h('h2', {}, t('history_title')),
    me.history?.length ? me.history.slice(0, 15).map(x => h('div', { class: 'item' }, h('div', { class: 'badge' }, icon(x.free ? 'gift' : 'heart', 20)),
      h('div', { class: 'grow' }, h('h3', {}, [x.bouquets > 0 && t(x.bouquets === 1 ? 'history_one' : 'history_many', { n: x.bouquets }), x.free > 0 && t('history_free')].filter(Boolean).join(' · ')),
        h('div', { class: 'soft' }, when(x.at))))) : h('p', { class: 'soft' }, t('history_empty')));
}

function dates(list) {
  return h('section', { class: 'reveal' },
    h('div', { class: 'row between heading' }, h('h2', {}, t('dates_title')), h('button', { class: 'link', onclick: () => occasionForm() }, '+ ' + t('add'))),
    h('div', { class: 'rail' },
      list.map(({ o, w }) => h('article', { class: 'poster ' + w.mood },
        h('div', { class: 'date' }, o.day ? h('b', {}, String(o.day)) : null, h('span', {}, monthName(o.month, 'short')), o.year ? h('span', {}, String(o.year)) : null),
        h('h3', {}, o.label), h('p', {}, w.text),
        h('div', { class: 'row' },
          h('button', { class: 'round ghost', 'aria-label': t('edit'), onclick: () => occasionForm(o) }, icon('edit', 16)),
          h('button', { class: 'round ghost', 'aria-label': t('delete'), onclick: () => removeOccasion(o) }, icon('trash', 16))))),
      h('button', { class: 'poster addnew', onclick: () => occasionForm() }, icon('plus', 34), h('span', {}, t('add_occasion').replace('+ ', '')))),
    list.length ? null : h('p', { class: 'soft' }, t('days_sub')));
}

function home(news = { fresh: 0, unlocked: false }, enter = false) {
  const list = me.occasions.map(o => ({ ...o, label: occTitle(o) })).map(o => ({ o, w: when(o) })).sort((a, b) => (b.w.mood === 'today') - (a.w.mood === 'today') || a.w.left - b.w.left);
  const banners = list.filter(x => x.w.mood).slice(0, 2);
  app.className = enter ? 'home enter' : 'home';
  app.replaceChildren(
    h('header', { class: 'topbar' },
      h('button', { class: 'avatar', 'aria-label': t('profile'), onclick: profile }, initials(me.name)),
      logo(),
      h('div', { class: 'row' }, globeButton(), whatsappButton(orderOnWhatsApp))),
    h('div', { class: 'hello' }, h('h1', {}, t('namaste', { name: me.name })), h('p', {}, t('how3'))),
    ...banners.map(({ o, w }) => h('button', { class: 'wish ' + w.mood, onclick: () => w.mood === 'passed' ? null : orderOnWhatsApp() },
      icon(w.mood === 'passed' ? 'heart' : 'gift'), h('span', { class: 'grow' }, w.text))),
    me.enrolled ? journey() : h('section', { class: 'card journey center reveal' }, h('div', { class: 'badge big' }, icon('gift', 30)), h('h2', {}, t('join_title')),
      h('p', { class: 'soft' }, t('join_text')), h('button', { class: 'wide', onclick: () => joinSheet() }, t('join_btn'))),
    giftCard(),
    history(),
    dates(list),
    h('section', { class: 'card order reveal' }, h('div', { class: 'grow' }, h('h2', {}, t('order_title')), h('p', {}, t('order_sub'))),
      h('button', { class: 'wa wide', onclick: orderOnWhatsApp }, t('order_btn'))),
    h('footer', { class: 'reveal' }, h('h3', {}, t('follow')),
      h('button', { class: 'insta wide', onclick: () => openLink(CONFIG.instagram) }, 'Instagram · Demo Flower Shop'),
      h('button', { class: 'insta wide', onclick: () => openLink(CONFIG.decor_instagram) }, 'Instagram · Event Decorations'),
      h('p', {}, t('lifetime', { n: me.lifetime }))));
  app.querySelectorAll('.reveal').forEach(el => enter ? watcher.observe(el) : el.classList.add('seen'));
  hideSplash();
}

// Not logged in: the whole home page, with a log-in card where the progress line and QR would be.
function guestHome() {
  const shop = { name: '', code: '' };
  const order = () => openLink(CONFIG.whatsapp && `https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(t('guest_order'))}`);
  closeOverlay();
  app.className = 'home enter';
  app.replaceChildren(
    h('header', { class: 'topbar' }, h('button', { class: 'round ghost', 'aria-label': t('login'), onclick: loginScreen }, icon('user')), logo(),
      h('div', { class: 'row' }, globeButton(), whatsappButton(order))),
    h('div', { class: 'hello' }, h('h1', {}, t('guest_title')), h('p', {}, t('how3'))),
    h('section', { class: 'card journey center' }, h('div', { class: 'badge big' }, icon('gift', 30)), h('h2', {}, t('login_join')),
      h('button', { class: 'wide', onclick: loginScreen }, t('login')), h('button', { class: 'ghost wide', onclick: signupScreen }, t('signup'))),
    h('section', { class: 'card gifting center' }, h('span', { class: 'tag' }, t('gift_tag')), h('h2', {}, t('gift_title')), grandBouquet(14, true),
      h('button', { class: 'link', onclick: howItWorks }, t('how_title'))),
    h('section', {}, h('div', { class: 'row between heading' }, h('h2', {}, t('dates_title')), h('button', { class: 'link', onclick: loginScreen }, '+ ' + t('add'))),
      h('p', { class: 'soft' }, t('days_sub'))),
    h('section', { class: 'card order' }, h('div', { class: 'grow' }, h('h2', {}, t('order_title')), h('p', {}, t('order_sub'))), h('button', { class: 'wa wide', onclick: order }, t('order_btn'))),
    h('footer', {}, h('h3', {}, t('follow')),
      h('button', { class: 'insta wide', onclick: () => openLink(CONFIG.instagram) }, 'Instagram · Demo Flower Shop'),
      h('button', { class: 'insta wide', onclick: () => openLink(CONFIG.decor_instagram) }, 'Instagram · Event Decorations'),
      h('button', { class: 'insta wide', onclick: installGuide }, t('install_title'))));
  hideSplash(); window.scrollTo(0, 0);
}

async function refresh() {
  if (refreshing || !token) return;
  refreshing = true;
  if (!app.children.length) app.replaceChildren(skeleton());
  try {
    const card = await rpc('c_me', { p_token: token });
    if (!card.must_change) {
      if (store.get('lang_pending')) {   // changed on this phone before logging in: save it
        store.del('lang_pending'); card.lang = lang; await rpc('c_set_lang', { p_token: token, p_lang: lang });
      } else if (card.lang !== lang) { await setLang(card.lang); if (me) home(undefined, true); }   // otherwise the account's wins
    }
    if (card.must_change) changePinScreen();
    else {
      const first = !me || !app.classList.contains('home'), changed = JSON.stringify(card) !== JSON.stringify(me);
      me = card;
      if (changed || first) {
        const news = whatsNew(card);
        // Close the QR screen when there is something to celebrate.
        if (news.fresh || news.unlocked) { closeOverlay(); stopPoll(); keepAwake(false); }
        home(news, first);
        celebrate(news);
      }
      startLive();
      if (first && !me.enrolled) joinSheet();          // ask to join straight after creating the account
      else if (first && !store.get('seen_how')) howItWorks();
    }
  } catch (e) {
    const saved = JSON.parse(store.get('me') || 'null');
    if (e.message === 'offline' && saved && !me) { me = saved; home(undefined, true); }   // show last card, QR still works
    netStatus();
    if (!me && e.message !== 'logged_out') show(header(), h('p', { class: 'soft center' }, t('err_offline')), h('button', { class: 'wide', onclick: start }, t('retry')));
    else if (!poll) fail(e);
  }
  refreshing = false;
}

async function start() {
  me = null;
  try {
    const first = !lang;               // first visit ever on this phone
    if (first) { T = await (await fetch('/i18n/en.json')).json(); }
    else if (!T.login) await setLang(lang);
    closeOverlay();
    if (!CONFIG.url || !CONFIG.key) return show(h('div', { class: 'card' }, 'Setup pending: add your Supabase URL and key to config.js'));
    const code = new URLSearchParams(location.hash.slice(1)).get('setup');
    if (first) { lang = 'en'; if (!token) guestHome(); lang = null; return pickLanguage(); }   // the page is there behind the choice
    if (code) return setupScreen(code);
    if (!token) return guestHome();
    await refresh();
  } catch (e) {
    hideSplash();
    app.replaceChildren(h('div', { class: 'card empty' }, h('p', {}, 'No internet. Please try again.'), h('button', { class: 'wide', onclick: () => location.reload() }, 'Try again')));
  }
}

document.addEventListener('visibilitychange', () => { if (!document.hidden && me) refresh(); });
netStatus();
start();
