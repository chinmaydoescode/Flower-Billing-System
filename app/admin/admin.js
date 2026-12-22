// Admin side: scan/search, register, add bouquets, billing, catalog, reports.
const ADMIN_KEY = 'fb_admin';
const app = $('#app');
let auth = JSON.parse(localStorage.getItem(ADMIN_KEY) || 'null');
let me = null, scanner = null;

const ERRORS = {
  offline: 'No internet.', not_admin: 'This login is not an admin.', boss_only: 'Only the BOSS can see this.', bad_discount: 'The discount is more than the bill.',
  bad_phone: 'Enter a 10-digit Indian mobile number.', phone_taken: 'This number is already registered. Search for it instead.',
  bad_name: 'Enter a name.', bad_prices: 'Enter a price above 0.', no_lines: 'Add at least one item.',
  item_gone: 'An item was removed from the catalog. Delete that line and add it again.', too_many_bouquets: 'At most 50 bouquets on one bill.', not_found: 'Customer not found.',
  too_late: 'Too late to undo.', undo_newer: 'Undo the newer entry first.',
  reward_gone: 'That reward is used or expired.', same_bill: 'This reward was just earned. It cannot be used on the same bill.',
  has_pin: 'This customer already has a PIN.', need_reason: 'Type a short reason.', bad_split: 'Cash and UPI add up to more than the total.', bad_advance: 'The advance is more than the order total.', today_only: 'You can only add today’s expenses.', bad_note: 'The note is too long.', bad_date: 'Choose a deadline date.', confirm_customer: 'Confirm this customer first.', bad_qty: 'Quantity must be a whole number from 1 to 500.',
  bad_lang: 'Choose a language.', bad_kind: 'Choose the type of date.', bad_payment: 'Choose Cash, UPI or Pending.', wrong_login: 'Wrong username or PIN.', need_customer: 'A bouquet joins the loyalty program: add their mobile number.', bad_image: 'That picture could not be used.'
};
// Only our own messages are shown; anything unknown stays private.
const fail = e => toast(ERRORS[e.message] || 'Something went wrong, try again.');
const askReason = question => (prompt(question) || '').trim();   // empty = stop
const day = d => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const time = d => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

// ---------- Login ----------
async function tokenRequest(type, body) {
  let res;
  try {
    res = await fetch(`${CONFIG.url}/auth/v1/token?grant_type=${type}`, { method: 'POST', headers: { apikey: CONFIG.key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error('offline'); }
  if (!res.ok) throw new Error('wrong_login');
  const data = await res.json();
  auth = { access: data.access_token, refresh: data.refresh_token, expires: Date.now() + (data.expires_in - 60) * 1000 };
  localStorage.setItem(ADMIN_KEY, JSON.stringify(auth));
}

async function call(name, args) {
  if (!auth) throw new Error('not_admin');
  if (Date.now() > auth.expires) {
    try { await tokenRequest('refresh_token', { refresh_token: auth.refresh }); }
    catch (e) { if (e.message !== 'offline') { signOut(); throw new Error('not_admin'); } throw e; }
  }
  try { return await rpc(name, args, auth.access); }
  catch (e) { if (e.message === 'not_admin') signOut(); throw e; }   // removed staff are signed out at once
}

function signOut() { auth = me = null; localStorage.removeItem(ADMIN_KEY); loginScreen(); }

// A form whose button is disabled while saving, so nothing is added twice.
function form(children, onSubmit) {
  return h('form', { class: 'card', onsubmit: async e => {
    e.preventDefault();
    const btn = e.submitter; btn.disabled = true;
    try { await onSubmit(); } catch (err) { fail(err); }
    btn.disabled = false;
  } }, children);
}
function action(label, fn, cls = '') {
  return h('button', { type: 'button', class: cls, onclick: async e => {
    const btn = e.currentTarget; btn.disabled = true;
    try { await fn(); } catch (err) { fail(err); }
    btn.disabled = false;
  } }, label);
}

const unverified = () => h('span', { class: 'tag warn' }, 'Unverified');
// Online sign-ups have no OTP, so staff check the number once at the counter.
const confirmCard = (c, again) => h('div', { class: 'card banner' }, h('h3', {}, 'Signed up online, not yet confirmed'),
  h('p', {}, `Is ${c.phone} really the person here? Ask them to show their QR or call the number. If it is not theirs, use Reset PIN.`),
  action('Yes, confirm customer', async () => { await call('a_verify', { p_id: c.id }); await again(); }, 'wide'));
const initials = name => name.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const hero = (title, sub, ...buttons) => h('div', { class: 'hero short' }, h('div', { class: 'row between' }, h('img', { class: 'brand', src: '/logo.svg', alt: 'Demo Flower Shop' }), h('div', { class: 'row' }, buttons)), h('h1', {}, title), sub ? h('p', {}, sub) : null);

function loginScreen() {
  const user = h('input', { required: true, autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' });
  const pin = h('input', { type: 'password', inputmode: 'numeric', required: true, autocomplete: 'current-password' });
  $('.nav')?.remove(); $('#overlay')?.remove();
  app.className = 'enter';
  shown = '';
  app.replaceChildren(hero('Shop counter', 'For the shop team'), form([
    h('label', {}, 'Username'), user, h('label', {}, 'PIN'), pin, h('button', { class: 'wide' }, 'Log in')
  ], async () => {
    const name = user.value.trim().toLowerCase();
    await tokenRequest('password', { email: name.includes('@') ? name : name + '@shop.local', password: pin.value });
    await start();
  }));
}

// ---------- Layout ----------
let shown = '';
const boss = () => me.role === 'boss';
// The first four sit on the phone's bottom bar; the rest are under "More". iPad shows them all.
const TABS = () => [['Counter', counter, 'scan'], ['Bill', billing, 'bill'], ['Booking', bookings, 'calendar'], ['Customers', customers, 'people'], ['Occasions', occasions, 'bell'],
  ['Catalog', catalogPage, 'grid'], ['New', register, 'plus'],
  ...(boss() ? [['Money', money, 'rupee'], ['Loyalty', loyalty, 'heart'], ['Reports', reports, 'chart'], ['Activity', activity, 'check']] : [['Money', spending, 'rupee']])];

let sheetClosed = null;   // runs if the sheet is closed without finishing (for example, to slide a switch back)
function sheet(...nodes) {
  closeSheet();
  const o = h('div', { class: 'overlay sheetbg', id: 'overlay', onclick: e => { if (e.target === o) closeSheet(); } }, h('div', { class: 'sheet' }, ...nodes));
  document.body.append(o);
}
function closeSheet() { stopScan(); const f = sheetClosed; sheetClosed = null; $('#overlay')?.remove(); f?.(); }

// Show grey boxes at once, and a retry button instead of a blank screen if it fails.
async function open_(fn) {
  closeSheet(); stopScan();
  shown = '';
  app.replaceChildren(skeleton());
  try { await fn(); }
  catch (e) {
    fail(e);
    app.replaceChildren(h('div', { class: 'card empty' }, h('p', {}, e.message === 'offline' ? 'No internet.' : 'Could not load this screen.'),
      h('button', { class: 'wide', onclick: () => open_(fn) }, 'Try again')));
  }
}

function page(tab, title, sub, ...nodes) {
  stopScan(); closeSheet();
  const go = fn => () => open_(fn);
  app.className = shown === title ? '' : 'enter';   // don't replay the animation after a save
  const same = shown === title;
  shown = title;
  app.replaceChildren(...[hero(title, sub, h('button', { class: 'round glass', 'aria-label': 'Log out', onclick: signOut }, icon('logout'))), ...nodes].flat(Infinity).filter(Boolean));
  $('.nav')?.remove();
  const tabs = TABS();
  const button = ([name, fn, pic], i) => h('button', { class: (name === tab ? 'on' : '') + (i > 3 ? ' extra' : ''), onclick: go(fn) }, icon(pic), name);
  document.body.append(h('nav', { class: 'nav' }, tabs.map(button),
    h('button', { class: 'more' + (tabs.findIndex(t => t[0] === tab) > 3 ? ' on' : ''), onclick: () => sheet(h('div', { class: 'tiles' },
      tabs.slice(4).map(([name, fn, pic]) => h('button', { class: 'ghost tile', onclick: go(fn) }, icon(pic), name)))) }, icon('more'), 'More')));
  if (!same) window.scrollTo(0, 0);
}

const money_ = n => '₹' + Number(n).toLocaleString('en-IN');
const billNo = no => 'FB-' + String(no).padStart(4, '0');
const isoDay = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const thisMonth = () => { const d = new Date(); return [isoDay(new Date(d.getFullYear(), d.getMonth(), 1)), isoDay(d)]; };
const chipRow = (options, current, pick) => h('div', { class: 'chips' }, options.map(([value, label]) =>
  h('button', { type: 'button', class: value === current ? '' : 'ghost', onclick: () => pick(value) }, label)));

// ---------- Counter: scan or search ----------
function stopScan() { if (scanner) { const s = scanner; scanner = null; s.stop().then(() => s.clear()).catch(() => {}); } }

async function scanInto(box, found) {
  await loadScript('/vendor/html5-qrcode.min.js');
  stopScan();
  box.id = 'reader';
  scanner = new Html5Qrcode('reader');
  let done = false;
  try {
    await scanner.start({ facingMode: 'environment' }, { fps: 10, qrbox: 230 }, async code => {
      if (done) return;
      done = true;
      stopScan();
      try { await found(await call('a_by_qr', { p_code: code })); } catch (e) { fail(e); }
    });
    if (!box.isConnected) stopScan();   // the screen changed while the camera was starting
  } catch { scanner = null; box.replaceChildren(h('p', { class: 'soft' }, 'Camera not available. Allow camera access, or add the customer below.')); }
}

function results(list, open = id => customer(id).catch(fail), extra = c => `${c.phone} · ${c.code}`) {
  if (!list.length) return [h('p', { class: 'soft center' }, 'No customer found.')];
  return list.map(c => h('button', { type: 'button', class: 'item', onclick: () => open(c.id) },
    h('div', { class: 'badge' }, initials(c.name)), h('div', { class: 'grow' }, h('h3', {}, c.name, c.verified === false ? unverified() : null), h('div', { class: 'soft' }, extra(c))), icon('arrow', 18)));
}

function counter() {
  const q = h('input', { type: 'search', placeholder: 'Name, phone or QR ID', 'aria-label': 'Search' });
  const out = h('div', {}), reader = h('div', {});
  const scanBtn = action('Scan customer QR', () => scanInto(reader, id => customer(id, null, true)), 'wide');
  scanBtn.prepend(icon('scan'));
  page('Counter', 'Counter', `Hello ${me.name} · ${boss() ? 'Boss' : 'Staff'}`,
    me.backup_due ? h('div', { class: 'card banner' }, h('h3', {}, 'Monthly backup is due'), action('Download full backup', async () => { await backup(); counter(); }, 'wide')) : null,
    h('div', { class: 'cols' },
    h('div', { class: 'card center' }, h('div', { class: 'orb' }, icon('qr')), scanBtn, reader),
    h('div', {}, h('button', { class: 'wide newbill', onclick: () => billing().catch(fail) }, icon('bill'), 'New bill'),
      form([q, h('button', { class: 'wide ghost' }, icon('search'), 'Search'), out], async () => out.replaceChildren(...results(await call('a_find', { p_q: q.value })))))));
}

// ---------- Customers ----------
let sortBy = 'az';
async function customers() {
  const all = await call('a_customers');
  const q = h('input', { type: 'search', placeholder: 'Filter by name, phone or ID', 'aria-label': 'Filter' });
  const out = h('div', {});
  const draw = () => {
    const needle = q.value.trim().toLowerCase();
    const list = all.filter(c => !needle || `${c.name} ${c.phone} ${c.code}`.toLowerCase().includes(needle));
    if (sortBy === 'za') list.reverse();
    if (sortBy === 'new') list.sort((a, b) => b.created_at.localeCompare(a.created_at));
    out.replaceChildren(...results(list, undefined, c => `${c.phone} · ${c.code} · ${c.bouquets} bouquets${c.spent == null ? '' : ' · ' + money_(c.spent)}`));
  };
  q.addEventListener('input', draw);
  const chips = h('div', {});
  const pick = v => { sortBy = v; chips.replaceChildren(chipRow([['az', 'Name A–Z'], ['za', 'Name Z–A'], ['new', 'Newest']], sortBy, pick)); draw(); };
  page('Customers', 'Customers', `${all.length} in total`, h('div', { class: 'card' }, q, chips, out));
  pick(sortBy);
}

// ---------- Occasions ----------
let occRange = 7;
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const heading = o => [o.kind === 'other' ? 'Occasion' : cap(o.kind), o.who && !['self', 'other'].includes(o.who) ? cap(o.who) : ''].filter(Boolean).join(' · ');
const EMOJI = { birthday: '🎂', anniversary: '💞', other: '🎉' };
const WHO = {
  hi: { mom: 'माँ', dad: 'पापा', wife: 'पत्नी', husband: 'पति', parents: 'माता-पिता', son: 'बेटे', daughter: 'बेटी', brother: 'भाई', sister: 'बहन', friend: 'दोस्त' },
  mr: { mom: 'आई', dad: 'बाबा', wife: 'पत्नी', husband: 'पती', parents: 'आई-बाबा', son: 'मुलगा', daughter: 'मुलगी', brother: 'भाऊ', sister: 'बहीण', friend: 'मित्र' }
};
// Thoughtful messages. "before" = a reminder sent the day before (or earlier); "day" = the wish on the exact date.
function wish(o, lang, type) {
  const d = o.month_only ? new Date(o.date).toLocaleDateString(lang === 'en' ? 'en-IN' : lang + '-IN', { month: 'long' }) : day(o.date);
  const n = daysTo(o.date), s = me.shop, k = o.kind, own = !o.who || ['self', 'other'].includes(o.who), who = own ? '' : o.who;
  const M = {
    en: {
      hi: `Hi ${o.name}! 🌸`, bye: `— ${s} 🌷`,
      when: o.month_only ? `in ${d}` : n === 1 ? 'tomorrow' : n === 0 ? 'today' : `on ${d}`,
      whose: own ? 'your' : `your ${who}'s`,
      what: { birthday: 'birthday', anniversary: 'anniversary', other: o.label && o.label !== 'Occasion' ? o.label : 'special day' },
      before: { birthday: w => `A little heads-up: ${w.whose} birthday is ${w.when} 🎂\n${own ? "We'd love to help you celebrate with fresh flowers." : 'A fresh bouquet is the sweetest way to make their day.'} Shall we keep a bouquet ready for you? 💐`,
        anniversary: w => `A gentle reminder: ${w.whose} anniversary is ${w.when} 💞\n${own ? 'Celebrate your love with flowers picked fresh for you.' : 'Flowers are a lovely way to wish them.'} Shall we keep a bouquet ready for you? 💐`,
        other: w => `A gentle reminder: ${w.whose} ${w.what} is ${w.when} 🎉\nShall we keep a fresh bouquet ready for the celebration? 💐` },
      day: { birthday: () => own ? `Happy Birthday! 🎂🌸\nWishing you a day full of love, laughter and blooms, and a year even brighter than the last. ✨\nTreat yourself to fresh flowers today. We're here whenever you like. 💐`
          : `Today is your ${who}'s birthday 🎂\nSay it with flowers: a fresh bouquet will make their day special. We can have one ready for you in no time. 💐`,
        anniversary: () => own ? `Happy Anniversary! 💞🌸\nWishing you many more years of love, togetherness and happy memories. May your bond keep blooming like fresh flowers. 💐\nSurprise your partner today. We'd be delighted to prepare a bouquet for you.`
          : `Today is your ${who}'s anniversary 💞\nA bouquet is a lovely way to wish them. We'll keep one ready for you. 💐`,
        other: w => `Wishing you a wonderful ${w.what} today! 🎉🌸\nMake it even more special with a fresh bouquet. We're here for you. 💐` }
    },
    hi: {
      hi: `नमस्ते ${o.name} जी! 🌸`, bye: `— ${s} 🌷`,
      when: o.month_only ? `${d} में` : n === 1 ? 'कल' : n === 0 ? 'आज' : `${d} को`,
      whose: own ? 'आपका' : `${WHO.hi[who] || who} का`,
      what: { birthday: 'जन्मदिन', anniversary: 'सालगिरह', other: o.label && o.label !== 'Occasion' ? o.label : 'खास दिन' },
      before: { birthday: w => `एक छोटी सी याद दिलाना चाहते थे: ${own ? 'आपका' : (WHO.hi[who] || who) + ' का'} जन्मदिन ${w.when} है 🎂\n${own ? 'ताज़े फूलों के साथ इसे और खास बनाइए।' : 'ताज़े फूलों से बढ़कर कोई तोहफ़ा नहीं।'} क्या हम आपके लिए एक गुलदस्ता तैयार रखें? 💐`,
        anniversary: w => `एक छोटी सी याद: ${own ? 'आपकी' : (WHO.hi[who] || who) + ' की'} सालगिरह ${w.when} है 💞\n${own ? 'अपने प्यार का जश्न ताज़े फूलों के साथ मनाइए।' : 'फूल शुभकामना देने का सबसे सुंदर तरीका हैं।'} क्या हम एक गुलदस्ता तैयार रखें? 💐`,
        other: w => `एक छोटी सी याद: ${w.what} ${w.when} है 🎉\nक्या हम जश्न के लिए ताज़ा गुलदस्ता तैयार रखें? 💐` },
      day: { birthday: () => own ? `जन्मदिन मुबारक हो! 🎂🌸\nआपका दिन प्यार, हँसी और खुशियों के फूलों से भरा रहे, और आने वाला साल पिछले से भी बेहतर हो। ✨\nआज ताज़े फूलों से खुद को भी खुश कीजिए। हम हमेशा आपके साथ हैं। 💐`
          : `आज आपके ${WHO.hi[who] || who} का जन्मदिन है 🎂\nफूलों के साथ अपनी बात कहिए: एक ताज़ा गुलदस्ता उनका दिन खास बना देगा। हम तुरंत तैयार कर देंगे। 💐`,
        anniversary: () => own ? `सालगिरह मुबारक हो! 💞🌸\nआपका साथ यूँ ही प्यार और खुशियों से महकता रहे, ताज़े फूलों की तरह। 💐\nआज अपने साथी को सरप्राइज़ दीजिए। हम आपके लिए गुलदस्ता तैयार करके खुश होंगे।`
          : `आज आपके ${WHO.hi[who] || who} की सालगिरह है 💞\nगुलदस्ता शुभकामना देने का सुंदर तरीका है। हम आपके लिए तैयार रखेंगे। 💐`,
        other: w => `आज के ${w.what} की हार्दिक शुभकामनाएँ! 🎉🌸\nइसे ताज़े गुलदस्ते के साथ और खास बनाइए। हम आपके लिए यहाँ हैं। 💐` }
    },
    mr: {
      hi: `नमस्कार ${o.name}! 🌸`, bye: `— ${s} 🌷`,
      when: o.month_only ? `${d} महिन्यात` : n === 1 ? 'उद्या' : n === 0 ? 'आज' : `${d} रोजी`,
      whose: own ? 'तुमचा' : `तुमच्या ${WHO.mr[who] || who}`,
      what: { birthday: 'वाढदिवस', anniversary: 'लग्नाचा वाढदिवस', other: o.label && o.label !== 'Occasion' ? o.label : 'खास दिवस' },
      before: { birthday: w => `एक छोटीशी आठवण: ${own ? 'तुमचा' : 'तुमच्या ' + (WHO.mr[who] || who) + ' यांचा'} वाढदिवस ${w.when} आहे 🎂\n${own ? 'ताज्या फुलांनी तो आणखी खास करा.' : 'ताज्या फुलांपेक्षा सुंदर भेट नाही.'} आम्ही तुमच्यासाठी पुष्पगुच्छ तयार ठेवू का? 💐`,
        anniversary: w => `एक छोटीशी आठवण: ${own ? 'तुमचा' : 'तुमच्या ' + (WHO.mr[who] || who) + ' यांचा'} लग्नाचा वाढदिवस ${w.when} आहे 💞\n${own ? 'तुमचे प्रेम ताज्या फुलांसोबत साजरे करा.' : 'फुले शुभेच्छा देण्याचा सुंदर मार्ग आहेत.'} आम्ही पुष्पगुच्छ तयार ठेवू का? 💐`,
        other: w => `एक छोटीशी आठवण: ${w.what} ${w.when} आहे 🎉\nआम्ही आनंदाच्या क्षणासाठी ताजा पुष्पगुच्छ तयार ठेवू का? 💐` },
      day: { birthday: () => own ? `वाढदिवसाच्या हार्दिक शुभेच्छा! 🎂🌸\nतुमचा दिवस प्रेम, हास्य आणि फुलांनी भरलेला जावो, आणि येणारे वर्ष आणखी सुंदर ठरो. ✨\nआज ताज्या फुलांनी स्वतःलाही आनंद द्या. आम्ही सदैव तुमच्यासोबत आहोत. 💐`
          : `आज तुमच्या ${WHO.mr[who] || who} यांचा वाढदिवस आहे 🎂\nफुलांतून मन व्यक्त करा: ताजा पुष्पगुच्छ त्यांचा दिवस खास करेल. आम्ही लगेच तयार करू. 💐`,
        anniversary: () => own ? `लग्नाच्या वाढदिवसाच्या हार्दिक शुभेच्छा! 💞🌸\nतुमचे नाते ताज्या फुलांसारखे सदैव बहरत राहो. 💐\nआज जोडीदाराला सरप्राइज द्या. तुमच्यासाठी पुष्पगुच्छ तयार करायला आम्हाला आनंद होईल.`
          : `आज तुमच्या ${WHO.mr[who] || who} यांचा लग्नाचा वाढदिवस आहे 💞\nपुष्पगुच्छ हा शुभेच्छा देण्याचा सुंदर मार्ग आहे. आम्ही तुमच्यासाठी तयार ठेवू. 💐`,
        other: w => `आजच्या ${w.what} च्या हार्दिक शुभेच्छा! 🎉🌸\nताज्या पुष्पगुच्छाने तो आणखी खास करा. आम्ही तुमच्यासाठी इथे आहोत. 💐` }
    }
  }[lang];
  const w = { when: M.when, whose: M.whose, what: M.what[k] };
  return `${M.hi}\n\n${M[type === 'day' ? 'day' : 'before'][k](w)}\n\n${M.bye}`;
}

const daysTo = d => Math.round((new Date(d) - new Date(isoDay(new Date()))) / 86400000);
const monthOf = d => new Date(d).toLocaleDateString('en-IN', { month: 'long' });
const whenText = o => o.month_only ? `${monthOf(o.date)} (month only)` : `${day(o.date)} · ${daysTo(o.date) === 0 ? 'today' : daysTo(o.date) === 1 ? 'tomorrow' : `in ${daysTo(o.date)} days`}`;
const sentText = o => [o.sent && '✓ reminder sent', o.sent_day && '✓ wish sent'].filter(Boolean).join(' · ');

// One occasion: pick the language and the kind of message, read it, change it if you like, send it.
function occasionSheet(o) {
  const nowDay = daysTo(o.date) <= 0;
  let lang = ['en', 'hi', 'mr'].includes(o.lang) ? o.lang : 'en', type = nowDay ? 'day' : 'before';
  const box = h('textarea', { rows: 9, maxlength: 1000, 'aria-label': 'Message' }), body = h('div', {});
  const draw = (keepText) => {
    if (!keepText) box.value = wish(o, lang, type);
    const done = type === 'day' ? o.sent_day : o.sent;
    body.replaceChildren(
      h('label', {}, 'Language'), chipRow([['en', 'English'], ['hi', 'हिंदी'], ['mr', 'मराठी']], lang, v => { lang = v; draw(); }),
      h('label', {}, 'Message'), chipRow([['before', 'Day-before reminder'], ['day', 'On the day']], type, v => { type = v; draw(); }),
      type === 'day' && daysTo(o.date) > 0 ? h('p', { class: 'soft' }, `This date is ${daysTo(o.date)} day(s) away. Send the wish on the day itself.`) : null,
      box,
      !o.consent ? h('p', { class: 'soft' }, 'This customer has not agreed to receive offers.')
        : done ? h('p', { class: 'soft' }, '✓ This message was already sent for this date.')
        : waButton('Send on WhatsApp', o.phone, box.value, () => {
            call('a_mark_sent', { p_kind: type === 'day' ? 'occasion_day' : 'occasion', p_ref: o.id, p_date: o.date })
              .then(() => occasions()).catch(fail);
          }));
  };
  box.addEventListener('input', () => { const link = body.querySelector('a.wa'); if (link) link.href = waLink(o.phone, box.value); });
  draw();
  sheet(h('h2', {}, o.name), h('p', { class: 'soft' }, o.phone), h('p', {}, `${EMOJI[o.kind]} ${heading(o)} · ${whenText(o)}`), body,
    h('button', { class: 'ghost wide', onclick: () => open_(() => customer(o.customer)) }, 'Open customer'),
    h('button', { class: 'ghost wide', onclick: closeSheet }, 'Close'));
}

// A tab for each kind of occasion, a card for each customer in it.
let occTab = 'birthday';
async function occasions() {
  const all = await call('a_occasions');
  const range = boss() ? occRange : 7;
  const inRange = all.filter(x => daysTo(x.date) <= range);
  const tabs = [['birthday', '🎂 Birthday'], ['anniversary', '💞 Anniversary'], ['other', '🎉 Other']].map(([k, label]) => [k, `${label} (${inRange.filter(o => o.kind === k).length})`]);
  const list = inRange.filter(o => o.kind === occTab);
  page('Occasions', 'Occasions', `Next ${range > 31 ? '12 months' : range + ' days'}`,
    boss() ? chipRow([[7, '7 days'], [30, '30 days'], [400, 'Year']], occRange, v => { occRange = v; open_(occasions); }) : null,
    chipRow(tabs, occTab, v => { occTab = v; open_(occasions); }),
    list.length ? h('div', { class: 'grid' }, list.map(o => h('button', { class: 'card person', onclick: () => occasionSheet(o) },
      h('h3', {}, o.name), h('p', {}, `${heading(o)} · ${whenText(o)}`), h('p', { class: 'soft' }, sentText(o) || (daysTo(o.date) <= 0 ? 'Send the wish today' : 'Not sent yet')))))
      : h('div', { class: 'card empty' }, h('p', { class: 'soft' }, 'No dates in this period.')));
}

// ---------- UPI payment QR: scanning it opens the customer's UPI app with the exact amount filled in ----------
let qrLib = null;
async function qrMatrix(text) {
  qrLib ||= loadScript('/vendor/qrcode.js').catch(e => { qrLib = null; throw e; });
  await qrLib;
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  return q;
}
const upiLink = (amount, note) => `upi://pay?pa=${CONFIG.upi}&pn=${encodeURIComponent(me.shop)}&am=${Number(amount).toFixed(2)}&cu=INR&tn=${encodeURIComponent(String(note).slice(0, 40))}`;
// A card showing the QR for an exact amount. Nothing is shown if no UPI ID is set.
function upiCard(amount, note, title) {
  if (!CONFIG.upi || !(Number(amount) > 0)) return null;
  const img = h('img', { class: 'upiqr', alt: `UPI QR for ${money_(amount)}` });
  qrMatrix(upiLink(amount, note)).then(q => { img.src = q.createDataURL(8, 4); }).catch(() => img.replaceWith(h('p', { class: 'soft' }, 'Could not draw the QR. Pay to UPI ID: ' + CONFIG.upi)));
  return h('div', { class: 'card upi center' }, h('h3', {}, title), img, h('div', { class: 'count' }, money_(amount)),
    h('p', { class: 'soft' }, 'Scan with any UPI app. The amount is already filled in.'), h('small', { class: 'soft' }, 'UPI ID: ' + CONFIG.upi));
}

// ---------- Payment: cash, UPI, still to collect, or a mix ----------
function payState() { return { mode: 'Cash', cash: '', upi: '' }; }
const num = v => Math.max(0, Number(v) || 0);
// What the bill will say about payment: "Cash", "UPI", "Pending", or the parts of a split.
const label_ = o => [o.pay_cash > 0 && `Cash ${money_(o.pay_cash)}`, o.pay_upi > 0 && `UPI ${money_(o.pay_upi)}`, o.pay_pending > 0 && `Pending ${money_(o.pay_pending)}`].filter(Boolean).join(' · ');
const payText = o => o.payment === 'Split' ? label_(o) : o.payment;
// The payment lines of a bill. With an advance: what was taken and when, then what was paid at the end.
const how = (c, u) => c > 0 && u > 0 ? 'Cash + UPI' : u > 0 ? 'UPI' : 'Cash';
function payLines(o) {
  const adv = Number(o.advance_cash) + Number(o.advance_upi);
  if (!(adv > 0)) return [['Payment', payText(o)]];
  const nc = o.pay_cash - o.advance_cash, nu = o.pay_upi - o.advance_upi;
  return [[`Advance paid · ${day(o.advance_at)} (${how(o.advance_cash, o.advance_upi)})`, money_(adv)],
    nc + nu > 0 ? [`Paid at the end · ${day(o.created_at)} (${how(nc, nu)})`, money_(nc + nu)] : null,
    o.pay_pending > 0 ? ['Still to pay', money_(o.pay_pending)] : null].filter(Boolean);
}
function payPreview(st, total) {
  const cash = st.mode === 'Cash' ? total : st.mode === 'Split' ? num(st.cash) : 0, upi = st.mode === 'UPI' ? total : st.mode === 'Split' ? num(st.upi) : 0;
  const pend = Math.max(0, total - cash);
  return { payment: st.mode, pay_cash: cash, pay_upi: upi, pay_pending: pend };
}
const payArgs = st => st.mode === 'Split' ? { p_payment: 'Cash', p_cash: num(st.cash), p_upi: num(st.upi) } : { p_payment: st.mode };
const payOk = (st, total) => st.mode !== 'Split' || num(st.cash) + num(st.upi) <= total + 0.005 || (toast('Cash and UPI add up to more than the total.'), false);

let payRedraw = () => {};
function payBox(st, getTotal, onChange) {
  const left = h('p', { class: 'soft', 'aria-live': 'polite' }), box = h('div', {});
  const drawLeft = () => {
    const rest = getTotal() - num(st.cash) - num(st.upi);
    left.textContent = rest < -0.005 ? 'More than the total' : `Still to collect: ${money_(Math.max(0, rest))}`;
    left.classList.toggle('bad', rest < -0.005);
  };
  const input = (label, key) => h('div', { class: 'grow' }, h('label', {}, label), h('input', { type: 'number', min: 0, step: 'any', inputmode: 'decimal', value: st[key], oninput: e => { st[key] = e.target.value; drawLeft(); onChange?.(); } }));
  const draw = () => {
    box.replaceChildren(chipRow([['Cash', 'Cash'], ['UPI', 'UPI'], ['Pending', 'Pending'], ['Split', 'Split']], st.mode, v => { st.mode = v; draw(); }),
      ...(st.mode === 'Split' ? [h('div', {}, h('div', { class: 'row' }, input('Cash (₹)', 'cash'), input('UPI (₹)', 'upi')), left)] : []));
    drawLeft(); onChange?.();
  };
  draw();
  payRedraw = () => { drawLeft(); onChange?.(); };
  return box;
}

// Collect some or all of what is still owed.
function settleSheet(inv, after) {
  const owed = Number(inv.pay_pending);
  const cash = h('input', { type: 'number', min: 0, step: 'any', inputmode: 'decimal' }), upi = h('input', { type: 'number', min: 0, step: 'any', inputmode: 'decimal' });
  const qr = h('div', {}), showQr = () => qr.replaceChildren(...[upiCard(num(upi.value), billNo(inv.no), 'Scan to pay by UPI')].filter(Boolean));
  upi.addEventListener('input', showQr);
  sheet(form([h('h2', {}, `Collect ${money_(owed)}`), h('p', { class: 'soft' }, `${billNo(inv.no)} · ${inv.client_name}`),
    h('div', { class: 'choice' }, h('button', { type: 'button', class: 'ghost', onclick: () => { cash.value = owed; upi.value = ''; showQr(); } }, 'All in cash'), h('button', { type: 'button', class: 'ghost', onclick: () => { upi.value = owed; cash.value = ''; showQr(); } }, 'All by UPI')),
    h('div', { class: 'row' }, h('div', { class: 'grow' }, h('label', {}, 'Cash (₹)'), cash), h('div', { class: 'grow' }, h('label', {}, 'UPI (₹)'), upi)), qr,
    h('button', { class: 'wide' }, 'Save payment')], async () => {
    await call('a_settle', { p_id: inv.id, p_cash: num(cash.value), p_upi: num(upi.value) });
    closeSheet(); toast('Payment saved'); await after();
  }), h('button', { class: 'ghost wide', onclick: closeSheet }, 'Close'));
}

// ---------- Billing ----------
// Order of a bill: who (scan or type) → items → save → PDF.
const fresh = () => ({ request: crypto.randomUUID(), mode: 'bill', bookingId: null, note: '', deadline: '', adv: { on: false, mode: 'Cash', amount: '' }, photos: [], photosChanged: false, lines: [], client: null, loyalty: false, walkin: '', setup: null, pay: payState(), discount: '' });
let draft = fresh();
let items = [];
const kids = id => items.filter(i => i.parent_id === id);
const counts = i => i.stamp || items.find(p => p.id === i.parent_id)?.stamp;
const fullName = i => { const p = items.find(x => x.id === i.parent_id); return p ? `${p.name} · ${i.name}` : i.name; };
const hasClient = () => draft.client || draft.walkin;

// The Bill tab: a plus square, then every earlier bill as a square.
async function billing() {
  const [from, to] = thisMonth();
  const list = await call('a_invoices', { p_from: from, p_to: to });
  page('Bill', 'Bills', boss() ? 'This month' : 'Today and unpaid',
    h('div', { class: 'squares' },
      h('button', { class: 'square plus', onclick: () => { draft = fresh(); clientPage().catch(fail); } }, icon('plus', 44), h('b', {}, 'New bill')),
      hasClient() && draft.lines.length && draft.mode === 'bill' ? h('button', { class: 'square draft', onclick: () => itemsPage().catch(fail) }, icon('edit', 30), h('b', {}, 'Continue bill'), h('span', {}, draft.client?.name || draft.walkin)) : null,
      list.map(i => h('button', { class: 'square' + (i.voided_at ? ' void' : ''), onclick: () => invoiceView(i).catch(fail) },
        h('small', {}, billNo(i.no)), h('b', {}, i.client_name), h('span', { class: 'amount' }, money_(i.total)),
        h('small', { class: i.pay_pending > 0 && !i.voided_at ? 'due' : '' }, i.voided_at ? 'Cancelled' : `${i.pay_pending > 0 ? 'Owes ' + money_(i.pay_pending) : i.payment} · ${day(i.created_at)}`)))),
    list.length ? null : h('p', { class: 'soft center' }, 'No bills yet. Tap New bill to make the first one.'));
}

// Step 1: the camera stays open for scanning; below it, add the customer by hand.
let manualMode = 'existing';
// loyalty: true only when this customer was found by scanning their QR.
async function billFor(id, setup = null, loyalty = false) {
  draft.loyalty = loyalty;
  draft.client = await call('a_customer', { p_id: id });
  draft.walkin = ''; draft.setup = setup;
  await itemsPage();
}

async function clientPage() {
  const reader = h('div', { class: 'scanbox' }, h('p', { class: 'soft' }, 'Opening camera…'));
  const manual = h('div', {});
  const scanAgain = () => scanInto(reader, id => billFor(id, null, true)).catch(fail);

  const newForm = (start = '') => {
    const digits = /^[\d\s+]+$/.test(start);
    const name = h('input', { required: true, maxlength: 60, value: digits ? '' : start });
    const phone = h('input', { type: 'tel', inputmode: 'numeric', required: true, maxlength: 14, value: digits ? start : '' });
    const lang = h('select', {}, h('option', { value: 'en' }, 'English'), h('option', { value: 'hi' }, 'Hindi'), h('option', { value: 'mr' }, 'Marathi'));
    const consent = h('input', { type: 'checkbox' });
    return h('form', { onsubmit: async e => {
      e.preventDefault(); e.submitter.disabled = true;
      try {
        const r = await call('a_register', { p_name: name.value, p_phone: phone.value, p_consent: consent.checked, p_lang: lang.value });
        await billFor(r.id, r.setup);
      } catch (err) { fail(err); e.submitter.disabled = false; }
    } }, h('label', {}, 'Name'), name, h('label', {}, 'Mobile number'), phone, h('label', {}, 'Message language'), lang,
      h('label', { class: 'check' }, consent, h('span', {}, 'Agrees to receive offers')), h('button', { class: 'wide' }, 'Save and continue'),
      h('button', { type: 'button', class: 'link wide', onclick: () => { if (!name.value.trim()) return toast('Type a name first.'); draft.client = null; draft.loyalty = false; draft.walkin = name.value.trim(); itemsPage().catch(fail); } }, 'No mobile number? Bill without one'));
  };

  const search = () => {
    const out = h('div', {});
    let latest = 0;
    const q = h('input', { type: 'search', placeholder: 'Type name or phone number', 'aria-label': 'Find customer', oninput: async () => {
      const text = q.value.trim(), turn = ++latest;
      if (text.length < 2) return out.replaceChildren();
      try {
        const found = await call('a_find', { p_q: text });
        if (turn !== latest) return;
        out.replaceChildren(...(found.length ? results(found.slice(0, 8), id => billFor(id).catch(fail)) : [h('p', { class: 'soft' }, 'Not in the list.')]),
          h('button', { type: 'button', class: 'ghost wide', onclick: () => { manualMode = 'new'; drawManual(text); } }, icon('plus'), 'Add as new customer'));
      } catch (e) { fail(e); }
    } });
    return [q, out];
  };

  const drawManual = start => manual.replaceChildren(
    chipRow([['existing', 'Existing customer'], ['new', 'New customer']], manualMode, v => { manualMode = v; drawManual(); }),
    h('div', {}, manualMode === 'new' ? newForm(start) : search()));
  manualMode = 'existing';
  page(draft.mode === 'booking' ? 'Booking' : 'Bill', draft.mode === 'booking' ? 'New booking' : 'New bill', 'Step 1: who is it for?', h('div', { class: 'cols' },
    h('div', { class: 'card center' }, h('h2', {}, 'Scan their QR'), reader, h('button', { class: 'ghost wide', onclick: scanAgain }, icon('scan'), 'Restart camera')),
    h('div', { class: 'card' }, h('h2', {}, 'Add manually'), manual)));
  drawManual();
  scanAgain();
}

// Step 2: items, each picked from picture tiles.
function pickItem(parent) {
  const list = parent ? kids(parent.id) : items.filter(i => !i.parent_id);
  sheet(h('div', { class: 'row between' }, h('h2', {}, parent ? parent.name : 'Choose an item'),
      parent ? h('button', { class: 'ghost', onclick: () => pickItem() }, 'Back') : null),
    h('div', { class: 'squares' }, list.map(i => h('button', { class: 'square pic', onclick: () => kids(i.id).length ? pickItem(i) : priceItem(i) },
      picture(i), h('b', {}, i.name), i.price ? h('small', {}, money_(i.price)) : null))),
    list.length ? null : h('p', { class: 'soft' }, 'The catalog is empty. Add items under Catalog.'),
    h('button', { class: 'ghost wide', onclick: closeSheet }, 'Close'));
}

function priceItem(i) {
  const price = h('input', { type: 'number', min: 1, step: 'any', inputmode: 'decimal', required: true, value: i.price });
  const qty = h('input', { type: 'number', min: 1, max: 500, inputmode: 'numeric', required: true, value: 1 });
  sheet(form([h('div', { class: 'row' }, picture(i), h('h2', {}, fullName(i))), h('div', { class: 'row' }, h('div', { class: 'grow' }, h('label', {}, 'Price each (₹)'), price), h('div', {}, h('label', {}, 'Quantity'), qty)),
    h('button', { class: 'wide' }, 'Add to bill')], async () => {
    draft.lines.push({ item: i.id, name: fullName(i), stamp: counts(i), price: Number(price.value), qty: Number(qty.value) });
    await itemsPage();
  }), h('button', { class: 'ghost wide', onclick: () => pickItem() }, 'Back'));
  price.focus();
}

// The "Loyalty Program Bill" switch. Without onChange it only shows the state (bills: set by the QR scan).
function loyaltySwitch(on, onChange) {
  const box = h('input', { type: 'checkbox', role: 'switch', checked: on, disabled: !onChange, onchange: e => onChange(e.target.checked) });
  return h('label', { class: 'loyalty ' + (on ? 'yes' : 'no') }, h('b', {}, on ? 'Loyalty Program Bill' : 'NOT Loyalty Program Bill'),
    h('span', { class: 'switch' }, box, h('span', { class: 'slider' })));
}

// On a bill picked by name or number: scanning their QR turns the switch on.
function scanCard(c, done) {
  const box = h('div', {});
  const go = () => scanInto(box, async id => {
    if (id !== c.id) { toast('That QR is a different customer. Try again.'); return go(); }
    stopScan(); await done();
  });
  return h('div', { class: 'card center' }, h('p', { class: 'soft' }, `Scan ${c.name}'s QR to make this a Loyalty Program Bill.`), box, action('Scan their QR', go, 'ghost wide'));
}

// What the free 6th bouquet takes off, worked out the same way the database does it.
function sumFor(lines, c, discount, loyalty) {
  let stamps = c ? c.stamps : 0, full = c ? c.rewards.length > 0 : false, total = 0, off = 0, added = 0;
  if (!loyalty) c = null;   // not a loyalty bill: the bill counts for nothing on the loyalty card
  for (const l of lines) {
    total += l.price * l.qty;
    if (!l.stamp || !c) continue;
    for (let k = 0; k < l.qty; k++) {
      if (full) { off += l.price; full = false; stamps = 0; }
      else if (l.price >= me.min_price) { added++; if (++stamps >= c.needed) full = true; }
    }
  }
  const cut = Math.min(Math.max(Number(discount) || 0, 0), total - off);
  return { total: total - off - cut, off, cut, stamps: added };
}
const billSum = () => sumFor(draft.lines, draft.client, draft.discount, draft.loyalty);

function drawTotal() {
  const { total, off, cut } = billSum();
  $('#billtotal')?.replaceChildren(off ? h('p', { class: 'soft' }, `Free bouquet: − ${money_(off)}`) : '',
    cut ? h('p', { class: 'soft' }, `Discount: − ${money_(cut)}`) : '', h('div', { class: 'count' }, money_(total)));
  payRedraw();
}

// Under the switch: what it means for the bouquets on this bill.
function loyaltyNote(c, lines, on) {
  if (!on || !lines.some(l => l.stamp)) return null;
  const s = sumFor(lines, c, 0, on);
  return h('p', { class: 'soft center' }, s.stamps || s.off
    ? [s.stamps && `${s.stamps} bouquet${s.stamps === 1 ? '' : 's'} will be added.`, s.off && 'The free bouquet is applied.'].filter(Boolean).join(' ')
    : `Bouquets under ₹${me.min_price} do not count.`);
}

// Last look before saving.
function reviewPage() {
  const c = draft.client, { total, off, cut, stamps } = billSum();
  if (!payOk(draft.pay, total)) return;
  const row = (label, value, cls = '') => h('div', { class: 'row between line ' + cls }, h('span', {}, label), h('b', {}, value));
  page('Bill', 'Check the bill', c?.name || draft.walkin, h('div', { class: 'card invoice' },
    draft.lines.map(l => row(`${l.name} (${l.qty} × ${money_(l.price)})`, money_(l.qty * l.price))),
    off ? row('Free bouquet', '− ' + money_(off)) : null,
    cut ? row('Discount', '− ' + money_(cut)) : null,
    row('Total', money_(total), 'grand'), row('Payment', payText(payPreview(draft.pay, total)) || 'Cash'),
    c && draft.loyalty ? row('Stamps to be added', String(stamps)) : null),
    h('div', { class: 'card' }, loyaltySwitch(draft.loyalty), loyaltyNote(c, draft.lines, draft.loyalty)),
    upiCard(payPreview(draft.pay, total).pay_upi, 'Bill ' + me.shop, `Scan to pay ${money_(payPreview(draft.pay, total).pay_upi)} by UPI`),
    h('div', { class: 'noprint' },
      h('button', { class: 'wide', onclick: e => saveBill(e.currentTarget) }, 'Save bill and make PDF'),
      h('button', { class: 'ghost wide', onclick: () => open_(itemsPage) }, 'Back to edit')));
}

// The bill keeps the same request id until it is saved, so tapping again after a lost connection is safe.
async function saveBill(btn) {
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const inv = await call('a_save_invoice', { p_customer: draft.client?.id || null, p_name: draft.walkin, p_phone: '', p_register: false, ...payArgs(draft.pay), p_discount: Number(draft.discount) || 0,
      p_request: draft.request, p_loyalty: draft.loyalty, p_lines: draft.lines.map(({ item, price, qty }) => ({ item, price, qty })) });
    inv.setup = draft.setup;
    inv.missed = !inv.loyalty && draft.lines.some(l => l.stamp);
    draft = fresh();
    inv.justSaved = true;
    toast(inv.repeat ? 'This bill was already saved. Here it is.' : 'Bill saved');
    await invoiceView(inv);
  } catch (e) { fail(e); btn.disabled = false; btn.textContent = label; }
}

async function itemsPage() {
  if (!hasClient()) return clientPage();
  items = await call('a_catalog');
  const c = draft.client;
  const lines = draft.lines.map((l, n) => h('div', { class: 'item' },
    h('div', { class: 'grow' }, h('h3', {}, l.name), h('div', { class: 'soft' }, `${l.qty} × ${money_(l.price)}`)),
    h('b', {}, money_(l.qty * l.price)),
    h('button', { class: 'round ghost', 'aria-label': 'Remove line', onclick: () => { draft.lines.splice(n, 1); itemsPage().catch(fail); } }, icon('trash', 18))));
  const booking = draft.mode === 'booking';
  const pay = booking ? null : payBox(draft.pay, () => billSum().total);
  page(booking ? 'Booking' : 'Bill', c?.name || draft.walkin, c ? `${c.phone} · ${c.code} · ${c.rewards.length ? 'next bouquet is FREE' : `${c.stamps} of ${c.needed} bouquets`}` : 'No mobile number', h('div', { class: 'cols' },
    h('div', { class: 'card' }, h('h2', {}, 'Items'), lines,
      h('button', { class: 'ghost wide', onclick: () => pickItem() }, icon('plus'), draft.lines.length ? 'Add another line' : 'Add item'),
      h('button', { class: 'link wide', onclick: () => { draft.client = null; draft.loyalty = false; draft.walkin = ''; clientPage().catch(fail); } }, 'Change customer')),
    booking ? null : h('div', { class: 'card' }, loyaltySwitch(draft.loyalty), loyaltyNote(c, draft.lines, draft.loyalty)),
    !booking && c && c.verified && !draft.loyalty
      ? scanCard(c, async () => { draft.client = await call('a_customer', { p_id: c.id }); draft.loyalty = true; await itemsPage(); }) : null,
    !c && draft.lines.some(l => l.stamp) ? h('div', { class: 'card banner center' }, h('h2', {}, 'Add their mobile number'),
      h('p', {}, 'A bouquet enrols the customer in the loyalty program.'), h('button', { class: 'wide', onclick: () => clientPage().catch(fail) }, 'Add customer')) :
    c && !c.verified ? confirmCard(c, async () => { draft.client = await call('a_customer', { p_id: c.id }); await itemsPage(); }) :
    booking && draft.lines.length ? h('div', { class: 'card' }, h('h2', {}, draft.bookingId ? 'Change booking' : 'Booking details'),
      c ? [loyaltySwitch(draft.loyalty, on => { draft.loyalty = on; itemsPage().catch(fail); }), loyaltyNote(c, draft.lines, draft.loyalty)] : loyaltySwitch(false),
      h('label', {}, 'Deadline'), h('input', { type: 'date', required: true, min: isoDay(new Date()), value: draft.deadline, oninput: e => { draft.deadline = e.target.value; } }),
      advanceBox(),
      photoBox(),
      h('label', {}, 'Note'), h('textarea', { rows: 4, maxlength: 500, placeholder: 'Colours, message card, delivery address…', oninput: e => { draft.note = e.target.value; } }, draft.note),
      h('div', { class: 'center' }, h('div', { id: 'billtotal' })),
      h('button', { class: 'wide', onclick: e => saveBooking(e.currentTarget) }, draft.bookingId ? 'Save changes' : 'Save booking')) :
    draft.lines.length ? h('div', { class: 'card center' },
      h('label', {}, 'Discount (₹)'), h('input', { type: 'number', min: 0, step: 'any', inputmode: 'decimal', value: draft.discount, oninput: e => { draft.discount = e.target.value; drawTotal(); } }),
      h('label', {}, 'Payment'), pay, h('div', { id: 'billtotal' }), h('button', { class: 'wide', onclick: () => reviewPage() }, 'Review bill')) : null));
  drawTotal();
  if (!draft.lines.length) pickItem();
}

// The message that opens in the customer's WhatsApp chat.
function billText(inv) {
  const paid = [inv.pay_cash > 0 && `Cash ${money_(inv.pay_cash)}`, inv.pay_upi > 0 && `UPI ${money_(inv.pay_upi)}`].filter(Boolean).join(' · ');
  return [`Hi ${inv.client_name}! 🌸`, `Here is your bill from ${me.shop}.`, '', `Bill ${billNo(inv.no)} · ${day(inv.created_at)}`,
    ...inv.lines.map(l => `• ${l.name} × ${l.qty} = ${money_(l.qty * l.price)}`), '',
    inv.discount > 0 ? `Free bouquet: − ${money_(inv.discount)}` : null, inv.extra_discount > 0 ? `Discount: − ${money_(inv.extra_discount)}` : null,
    `Total: ${money_(inv.total)}`, ...(Number(inv.advance_cash) + Number(inv.advance_upi) > 0 ? payLines(inv).map(([k, v]) => `${k}: ${v}`) : [paid && `Paid: ${paid}`, inv.pay_pending > 0 && `Still to pay: ${money_(inv.pay_pending)}`]), inv.note ? `Note: ${inv.note}` : null, inv.pay_pending > 0 && CONFIG.upi ? `Pay the rest by UPI: ${CONFIG.upi}` : null, '', 'Thank you! 💐'].filter(x => x !== null && x !== false && x !== undefined && x !== 0).join('\n');
}

// Step 3: the invoice. Send opens their WhatsApp chat with the bill in it.
async function invoiceView(inv) {
  const pdf = await invoicePdf(inv, me.shop);
  const row = (a, b, cls = '') => h('div', { class: 'row between line ' + cls }, h('span', {}, a), h('b', {}, b));
  const canUndo = !inv.voided_at && Date.now() - new Date(inv.created_at) < me.undo_minutes * 60000;
  const again = async () => invoiceView(await call('a_invoice', { p_id: inv.id }));
  page('Bill', `Bill ${billNo(inv.no)}`, inv.voided_at ? 'Cancelled' : 'Ready to send',
    inv.justSaved ? h('div', { class: 'card done-card center noprint' }, h('div', { class: 'badge big sage' }, icon('check', 34)), h('h2', {}, 'Bill saved'),
      h('p', { class: 'soft' }, canUndo ? `You can undo it for ${me.undo_minutes} minutes.` : ''),
      inv.missed ? h('p', { class: 'soft' }, 'NOT a Loyalty Program Bill: bouquets were not counted.') : null) : null,
    h('div', { class: 'card invoice' }, h('img', { src: '/logo.svg', alt: me.shop, class: 'logo' }),
      h('p', {}, `${billNo(inv.no)} · ${time(inv.created_at)}`), h('p', {}, inv.client_name, inv.client_phone ? ` · ${inv.client_phone}` : ''),
      inv.lines.map(l => row(`${l.name} (${l.qty} × ₹${l.price})`, money_(l.qty * l.price))),
      inv.discount > 0 ? row('Free bouquet', '− ' + money_(inv.discount)) : null,
      inv.extra_discount > 0 ? row('Discount', '− ' + money_(inv.extra_discount)) : null,
      row('Total', money_(inv.total), 'grand'), ...payLines(inv).map(([k, v]) => row(k, v)), inv.note ? h('p', { class: 'note' }, 'Note: ' + inv.note) : null, photoGrid(inv.photos), inv.voided_at ? h('h2', {}, 'CANCELLED') : null),
    h('div', { class: 'noprint' },
      inv.voided_at ? null : inv.client_phone ? waPdfButton('Send PDF on WhatsApp', inv.client_phone, pdf)
        : h('p', { class: 'soft center' }, 'No mobile number, so WhatsApp cannot open. Download the PDF instead.'),
      h('button', { class: 'ghost wide', onclick: () => saveFile(pdf.name, pdf) }, 'Download PDF'),
      inv.pay_pending > 0 && !inv.voided_at ? upiCard(inv.pay_pending, billNo(inv.no), `Scan to pay the remaining ${money_(inv.pay_pending)}`) : null,
      inv.pay_pending > 0 && !inv.voided_at ? h('button', { class: 'wide', onclick: () => settleSheet(inv, again) }, `Collect ${money_(inv.pay_pending)}`) : null,
      inv.setup && welcomeButton({ lang: 'en', name: inv.client_name, phone: inv.client_phone }, inv.setup),
      inv.voided_at || !(canUndo || boss()) ? null : action(canUndo ? 'Undo this bill' : 'Cancel this bill', async () => {
        const why = askReason(`Why ${canUndo ? 'undo' : 'cancel'} bill ${billNo(inv.no)}?`);
        if (!why) return;
        await call('a_void_invoice', { p_id: inv.id, p_reason: why }); toast('Bill cancelled'); await billing();
      }, 'ghost wide'),
      h('button', { class: 'wide', onclick: () => billing().catch(fail) }, 'Done')));
}

// ---------- Bookings: an order now, made by a deadline ----------
let bookingTab = 'open';
// "Swipe to complete" slider: drag the knob all the way across (or press Enter on it) to finish.
function swipe(label, onDone) {
  const knob = h('button', { type: 'button', class: 'knob', 'aria-label': label }, icon('arrow', 22));
  const text = h('span', { class: 'text' }, label), track = h('div', { class: 'swipe' }, text, knob);
  let x = 0, start = null, max = 1;
  const move = v => { x = Math.max(0, Math.min(max, v)); knob.style.transform = `translateX(${x}px)`; text.style.opacity = String(1 - x / max); };
  const finish = () => { track.classList.remove('drag'); move(max); onDone(); };
  knob.addEventListener('pointerdown', e => { max = track.clientWidth - knob.offsetWidth - 8; start = e.clientX - x; knob.setPointerCapture(e.pointerId); track.classList.add('drag'); });
  knob.addEventListener('pointermove', e => { if (start !== null) move(e.clientX - start); });
  const up = () => { if (start === null) return; start = null; if (x >= max * 0.85) finish(); else { track.classList.remove('drag'); move(0); } };
  knob.addEventListener('pointerup', up); knob.addEventListener('pointercancel', up);
  knob.addEventListener('keydown', e => { if (['Enter', ' ', 'ArrowRight'].includes(e.key)) { e.preventDefault(); max = track.clientWidth - knob.offsetWidth - 8; finish(); } });
  track.reset = () => { track.classList.remove('drag'); move(0); };
  return track;
}
const swipeDone = label => h('div', { class: 'swipe done' }, h('span', { class: 'text' }, icon('check', 18), ' ' + label));

// Reference photos (optional, up to 6): pick several at once, see them, remove any.
const photoGrid = list => (list && list.length) ? h('div', { class: 'photos' }, list.map(src => h('img', { class: 'bookphoto', src, alt: 'Booking photo' }))) : null;
function photoBox() {
  const outer = h('div', {}), box = h('div', {});
  const draw = () => box.replaceChildren(...[h('label', {}, `Photos (optional, up to 6)${draft.photos.length ? ` · ${draft.photos.length} added` : ''}`),
    draft.photos.length ? h('div', { class: 'photos' }, draft.photos.map((p, n) => h('div', { class: 'thumb' }, h('img', { class: 'bookphoto', src: p.src, alt: 'Booking photo' }),
      h('button', { type: 'button', class: 'round ghost', 'aria-label': 'Remove photo', onclick: () => { draft.photos.splice(n, 1); draft.photosChanged = true; draw(); } }, icon('trash', 16))))) : null,
    draft.photos.length < 6 ? h('div', { class: 'row' }, h('button', { type: 'button', class: 'ghost wide', onclick: () => cam.click() }, 'Take photo'),
      h('button', { type: 'button', class: 'ghost wide', onclick: () => gal.click() }, 'Choose from gallery')) : null].filter(Boolean));
  const add = async e => {
    const files = [...e.target.files].slice(0, 6 - draft.photos.length); e.target.value = '';
    try { for (const f of files) draft.photos.push({ src: await bookingPhoto(f) }); draft.photosChanged = true; draw(); } catch { toast(ERRORS.bad_image); }
  };
  const cam = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: add });
  const gal = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: add });
  outer.append(box, cam, gal);
  draw();
  return outer;
}

// The text that opens in the customer's WhatsApp chat for a booking receipt.
function receiptText(b) {
  const adv = advOf(b), total = b.lines.reduce((s, l) => s + l.qty * l.price, 0);
  return [`Hi ${b.client_name}! 🌸`, `Thank you for your booking at ${me.shop}.`, '', `Booking receipt · ${day(b.created_at || new Date())}`,
    ...b.lines.map(l => `• ${l.name} × ${l.qty} = ${money_(l.qty * l.price)}`), '', `Order total (estimate): ${money_(total)}`,
    adv > 0 ? `Advance received: ${money_(adv)} (${how(num(b.advance_cash), num(b.advance_upi))}) on ${day(b.advance_at || b.created_at)}` : 'Advance received: none',
    `Pending amount: ${money_(Math.max(0, total - adv))}`, total - adv > 0 && CONFIG.upi ? `Pay the rest by UPI: ${CONFIG.upi}` : null, `Ready by: ${day(b.deadline)}`, b.note ? `Note: ${b.note}` : null, '', 'Thank you! 💐'].filter(x => x !== null).join('\n');
}

// The booking receipt: shown right after a booking is saved, and from any booking.
async function receiptView(b, photos, justSaved) {
  const pdf = await receiptPdf(b, photos, me.shop);
  const adv = advOf(b), total = b.lines.reduce((s, l) => s + l.qty * l.price, 0);
  const row = (x, y, cls = '') => h('div', { class: 'row between line ' + cls }, h('span', {}, x), h('b', {}, y));
  page('Booking', 'Booking receipt', justSaved ? 'Booking saved' : 'Ready to send',
    justSaved ? h('div', { class: 'card done-card center noprint' }, h('div', { class: 'badge big sage' }, icon('check', 34)), h('h2', {}, 'Booking saved')) : null,
    h('div', { class: 'card invoice' }, h('img', { src: '/logo.svg', alt: me.shop, class: 'logo' }),
      h('p', {}, b.client_name, b.client_phone ? ` · ${b.client_phone}` : ''),
      b.lines.map(l => row(`${l.name} (${l.qty} × ₹${l.price})`, money_(l.qty * l.price))),
      row('Order total (estimate)', money_(total), 'grand'),
      adv > 0 ? row(`Advance received · ${day(b.advance_at || b.created_at)} (${how(num(b.advance_cash), num(b.advance_upi))})`, money_(adv)) : row('Advance received', 'None'),
      row('Pending amount', money_(Math.max(0, total - adv))), row('Ready by', day(b.deadline)),
      b.note ? h('p', { class: 'note' }, 'Note: ' + b.note) : null,
      photoGrid(photos)),
    h('div', { class: 'noprint' },
      upiCard(Math.max(0, total - adv), 'Booking ' + b.client_name, `Scan to pay the remaining ${money_(Math.max(0, total - adv))}`),
      b.client_phone ? waPdfButton('Send PDF on WhatsApp', b.client_phone, pdf) : h('p', { class: 'soft center' }, 'No mobile number, so WhatsApp cannot open. Download the PDF instead.'),
      h('button', { class: 'ghost wide', onclick: () => saveFile(pdf.name, pdf) }, 'Download receipt PDF'),
            h('button', { class: 'wide', onclick: () => bookings().catch(fail) }, 'Done')));
}

// Advance payment on a booking: was one taken, how much, and how (cash or UPI).
const advOf = b => num(b.advance_cash) + num(b.advance_upi);
const advArgs = () => { const x = draft.adv, amt = x.on ? num(x.amount) : 0; return { p_adv_cash: x.mode === 'Cash' ? amt : 0, p_adv_upi: x.mode === 'UPI' ? amt : 0 }; };
function advanceBox() {
  const x = draft.adv, box = h('div', {});
  const total = () => draft.lines.reduce((s, l) => s + l.qty * l.price, 0);
  const left = h('p', { class: 'soft', 'aria-live': 'polite' });
  const drawLeft = () => {
    const rest = total() - num(x.amount);
    left.textContent = rest < -0.005 ? 'More than the order total' : `Pending amount: ${money_(Math.max(0, rest))}`;
    left.classList.toggle('bad', rest < -0.005);
  };
  const draw = () => {
    box.replaceChildren(h('label', {}, 'Advance payment taken?'), chipRow([['no', 'No'], ['yes', 'Yes']], x.on ? 'yes' : 'no', v => { x.on = v === 'yes'; draw(); }),
      ...(x.on ? [chipRow([['Cash', 'Cash'], ['UPI', 'UPI']], x.mode, v => { x.mode = v; draw(); }),
        h('label', {}, 'Advance amount (₹)'), h('input', { type: 'number', min: 0, step: 'any', inputmode: 'decimal', value: x.amount, oninput: e => { x.amount = e.target.value; drawLeft(); } }), left] : []));
    drawLeft();
  };
  draw();
  return box;
}
const dueText = d => { const n = daysTo(d); return n < 0 ? `${-n} day${n === -1 ? '' : 's'} late` : n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : day(d); };

async function startEdit(b) {
  items = await call('a_catalog');
  draft = fresh();
  Object.assign(draft, { mode: 'booking', loyalty: b.loyalty, bookingId: b.id, note: b.note, deadline: b.deadline,
    adv: advOf(b) > 0 ? { on: true, mode: num(b.advance_upi) > 0 ? 'UPI' : 'Cash', amount: String(advOf(b)) } : { on: false, mode: 'Cash', amount: '' }, walkin: b.customer_id ? '' : b.client_name,
    client: b.customer_id ? await call('a_customer', { p_id: b.customer_id }) : null,
    lines: b.lines.map(l => ({ item: l.item, name: l.name, price: l.price, qty: l.qty, stamp: counts(items.find(i => i.id === l.item)) })) });
  draft.photos = b.photo_count ? await call('a_booking_photos', { p_id: b.id }) : [];
  await itemsPage();
}

async function saveBooking(btn) {
  if (!draft.deadline) return toast('Choose a deadline date.');
  if (draft.adv.on && !(num(draft.adv.amount) > 0)) return toast('Type the advance amount, or choose No.');
  if (draft.adv.on && num(draft.adv.amount) > draft.lines.reduce((s, l) => s + l.qty * l.price, 0)) return toast('The advance is more than the order total.');
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const saved = await call('a_save_booking', { p_id: draft.bookingId, p_customer: draft.client?.id || null, p_name: draft.walkin, p_phone: '', p_note: draft.note,
      p_deadline: draft.deadline, p_loyalty: draft.loyalty, ...advArgs(), p_photos: draft.photosChanged ? draft.photos.map(p => p.id ? { id: p.id } : { data: p.src }) : null, p_lines: draft.lines.map(({ item, price, qty }) => ({ item, price, qty })) });
    const shown = draft.photos.map(p => p.src);
    draft = fresh();
    await receiptView(saved, shown, true);
  } catch (e) { fail(e); btn.disabled = false; btn.textContent = label; }
}

// Sliding the switch means "this order is finished": choose how it was paid and it becomes a bill.
async function completeSheet(b, slideBack) {
  items = await call('a_catalog');
  const client = b.customer_id ? await call('a_customer', { p_id: b.customer_id }) : null;
  const lines = b.lines.map(l => ({ ...l, stamp: counts(items.find(i => i.id === l.item)) }));
  const st = payState(); let disc = '', on = !!client && b.loyalty;
  const adv = advOf(b);
  const bill = () => sumFor(lines, client, disc, on).total;
  const total = () => Math.max(0, bill() - adv);   // what is still to pay now
  const totals = h('div', { class: 'center' });
  const draw = () => {
    const s = sumFor(lines, client, disc, on);
    totals.replaceChildren(s.off ? h('p', { class: 'soft' }, `Free bouquet: − ${money_(s.off)}`) : '', s.cut ? h('p', { class: 'soft' }, `Discount: − ${money_(s.cut)}`) : '', h('div', { class: 'row between line' }, h('span', {}, 'Bill total'), h('b', {}, money_(s.total))),
      adv ? h('div', { class: 'row between line' }, h('span', {}, `Advance paid · ${day(b.advance_at)} (${how(num(b.advance_cash), num(b.advance_upi))})`), h('b', {}, '− ' + money_(adv))) : '',
      h('p', { class: 'soft' }, 'Left to pay now'), h('div', { class: 'count' }, money_(Math.max(0, s.total - adv))),
      s.total < adv ? h('p', { class: 'bad' }, 'The advance is more than this bill. Lower the discount.') : '');
    payRedraw();
  };
  const loyalty = h('div', {});
  const drawLoyalty = () => loyalty.replaceChildren(...[loyaltySwitch(on, client ? v => { on = v; drawLoyalty(); draw(); } : null), loyaltyNote(client, lines, on)].filter(Boolean));
  const qr = h('div', {});
  const showQr = () => qr.replaceChildren(...[upiCard(payPreview(st, total()).pay_upi, 'Booking ' + b.client_name, `Scan to pay ${money_(payPreview(st, total()).pay_upi)} by UPI`)].filter(Boolean));
  const box = payBox(st, total, showQr);
  sheet(h('h2', {}, 'Booking finished'), h('p', { class: 'soft' }, `${b.client_name} · deadline ${dueText(b.deadline)}`),
    lines.map(l => h('div', { class: 'row between line' }, h('span', {}, `${l.name} (${l.qty} × ${money_(l.price)})`), h('b', {}, money_(l.qty * l.price)))),
    b.note ? h('p', { class: 'note' }, 'Note: ' + b.note) : null, loyalty,
    h('label', {}, 'Discount (₹)'), h('input', { type: 'number', min: 0, step: 'any', inputmode: 'decimal', oninput: e => { disc = e.target.value; draw(); } }),
    h('label', {}, adv ? 'Payment for the rest' : 'Payment'), box, qr, totals,
    h('button', { class: 'wide', onclick: async e => {
      const btn = e.currentTarget;
      if (bill() < adv - 0.005) return toast('The advance is more than this bill. Lower the discount.');
      if (!payOk(st, total())) return;
      btn.disabled = true; btn.textContent = 'Saving…';
      try {
        const made = await call('a_complete_booking', { p_id: b.id, ...payArgs(st), p_discount: Number(disc) || 0, p_loyalty: on });
        const inv = await call('a_invoice', { p_id: made.id });
        inv.justSaved = true; sheetClosed = null; closeSheet();
        await invoiceView(inv);
      } catch (err) { fail(err); btn.disabled = false; btn.textContent = 'Complete and make bill'; }
    } }, 'Complete and make bill'),
    h('button', { class: 'ghost wide', onclick: closeSheet }, 'Not yet'));
  sheetClosed = slideBack;
  drawLoyalty();
  draw();
}

function lazyPhotos(id) {
  const box = h('div', {});
  call('a_booking_photos', { p_id: id }).then(list => box.replaceChildren(photoGrid(list.map(x => x.src)))).catch(() => {});
  return box;
}

function bookingSheet(b) {
  sheet(h('h2', {}, b.client_name), h('p', { class: 'soft' }, [b.client_phone, b.code].filter(Boolean).join(' · ') || 'Walk-in'),
    h('p', {}, `Deadline: ${dueText(b.deadline)} (${day(b.deadline)})`),
    b.lines.map(l => h('div', { class: 'row between line' }, h('span', {}, `${l.name} (${l.qty} × ${money_(l.price)})`), h('b', {}, money_(l.qty * l.price)))),
    h('div', { class: 'row between line grand' }, h('span', {}, 'Estimated total'), h('b', {}, money_(b.gross))),
    advOf(b) > 0 ? [h('div', { class: 'row between line' }, h('span', {}, `Advance paid · ${day(b.advance_at)} (${how(num(b.advance_cash), num(b.advance_upi))})`), h('b', {}, money_(advOf(b)))),
      h('div', { class: 'row between line' }, h('span', {}, 'Pending amount'), h('b', {}, money_(Math.max(0, b.gross - advOf(b)))))] : null,
    b.note ? h('div', { class: 'bubble' }, b.note) : h('p', { class: 'soft' }, 'No note.'),
    b.photo_count ? lazyPhotos(b.id) : null,
    b.status === 'open' ? h('button', { class: 'ghost wide', onclick: () => { closeSheet(); open_(async () => receiptView(b, b.photo_count ? (await call('a_booking_photos', { p_id: b.id })).map(x => x.src) : [], false)); } }, 'Booking receipt') : null,
    b.status === 'open' ? [h('button', { class: 'wide', onclick: () => { closeSheet(); open_(() => startEdit(b)); } }, icon('edit'), 'Change items, note or deadline'),
      b.client_phone ? waButton('Message customer', b.client_phone, `Hi ${b.client_name}! Your booking at ${me.shop} is noted for ${day(b.deadline)}. 🌸`) : null,
      action('Cancel this booking', async () => {
        const why = askReason('Why cancel this booking?');
        if (!why) return;
        await call('a_cancel_booking', { p_id: b.id, p_reason: why }); closeSheet(); toast('Booking cancelled'); await bookings();
      }, 'ghost wide')] : b.invoice_id ? h('button', { class: 'wide', onclick: () => { closeSheet(); open_(async () => invoiceView(await call('a_invoice', { p_id: b.invoice_id }))); } }, 'Open the bill') : null,
    h('button', { class: 'ghost wide', onclick: closeSheet }, 'Close'));
}

async function bookings() {
  const list = await call('a_bookings', { p_status: bookingTab });
  const late = b => b.status === 'open' && daysTo(b.deadline) < 0;
  page('Booking', 'Bookings', bookingTab === 'open' ? 'Orders to make, earliest deadline first' : 'Finished in the last 60 days',
    h('div', { class: 'choice' },
      h('button', { onclick: () => { draft = fresh(); draft.mode = 'booking'; open_(clientPage); } }, icon('plus'), 'New booking'),
      draft.mode === 'booking' && hasClient() && draft.lines.length ? h('button', { class: 'ghost', onclick: () => open_(itemsPage) }, 'Continue booking') : null),
    chipRow([['open', 'To make'], ['done', 'Finished']], bookingTab, v => { bookingTab = v; open_(bookings); }),
    list.length ? h('div', { class: 'grid' }, list.map(b => h('div', { class: 'card booking' + (late(b) ? ' late' : '') },
      h('button', { class: 'plain', onclick: () => bookingSheet(b) }, h('h3', {}, b.client_name, b.verified === false ? unverified() : null),
        h('div', { class: 'soft' }, b.client_phone || 'No number')),
      h('div', { class: 'row between' }, h('b', { class: late(b) ? 'due' : '' }, `Deadline: ${dueText(b.deadline)}`), h('b', {}, money_(b.gross))),
      h('p', { class: 'soft' }, b.lines.map(l => `${l.name} × ${l.qty}`).join(', ')),
      b.photo_count ? h('p', { class: 'soft' }, `📷 ${b.photo_count} photo${b.photo_count > 1 ? 's' : ''}`) : null,
      advOf(b) > 0 ? h('div', { class: 'row between' }, h('span', {}, `Advance paid ${money_(advOf(b))} · ${day(b.advance_at)}`), h('b', {}, `Pending ${money_(Math.max(0, b.gross - advOf(b)))}`)) : null,
      b.note ? h('p', { class: 'note' }, 'Note: ' + b.note) : null,
      b.status === 'done' ? swipeDone('Completed and paid') : (() => {
        const sw = swipe('Swipe when done and paid', () => completeSheet(b, () => sw.reset()).catch(err => { sw.reset(); fail(err); }));
        return sw;
      })())))
      : h('div', { class: 'card empty' }, h('p', { class: 'soft' }, bookingTab === 'open' ? 'No open bookings. Tap New booking to add one.' : 'Nothing finished yet.')));
}

// ---------- Loyalty program ----------
let loyaltyRange = 'month', loyaltyDates = null;
async function loyalty() {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth(), iso = isoDay;
  const ranges = { month: [iso(new Date(y, m, 1)), iso(now)], last: [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))], six: [iso(new Date(y, m - 5, 1)), iso(now)], all: ['2000-01-01', iso(now)] };
  const [from, to] = loyaltyRange === 'custom' ? loyaltyDates : ranges[loyaltyRange];
  const d = await call('a_loyalty', { p_from: from, p_to: to });
  const tile = (label, value, note) => h('div', { class: 'card stat' }, h('span', {}, label), h('b', {}, String(value)), note ? h('small', {}, note) : null);
  const bars = (rows) => { const max = Math.max(1, ...rows.map(r => r[1])); return rows.map(([label, value, text]) => h('div', { class: 'rank' }, h('div', { class: 'row between' }, h('span', {}, label), h('b', {}, String(text ?? value))), h('i', { style: `width:${value / max * 100}%` }))); };
  const person = (p, note) => h('button', { class: 'item', onclick: () => customer(p.id).catch(fail) }, h('div', { class: 'badge' }, initials(p.name)), h('div', { class: 'grow' }, h('h3', {}, p.name), h('div', { class: 'soft' }, note)), icon('arrow', 18));
  const dateInput = (value, i) => h('input', { type: 'date', value, 'aria-label': i ? 'To' : 'From', onchange: e => { if (!e.target.value) return; loyaltyDates = [from, to]; loyaltyDates[i] = e.target.value; loyaltyRange = 'custom'; loyalty().catch(fail); } });

  page('Loyalty', 'Loyalty program', `${new Date(from).getFullYear() < 2001 ? 'All time' : `${day(from)} to ${day(to)}`}`,
    chipRow([['month', 'This month'], ['last', 'Last month'], ['six', '6 months'], ['all', 'All time']], loyaltyRange, v => { loyaltyRange = v; loyalty().catch(fail); }),
    h('div', { class: 'row' }, dateInput(from, 0), dateInput(to, 1)),
    boss() ? h('div', { class: 'stats' },
      tile('Sales to members', money_(d.member_sales), `others: ${money_(d.other_sales)}`),
      tile('Given away free', money_(d.free_value), 'price of free bouquets'),
      tile('Sales minus giveaways', money_(d.member_sales - d.free_value), 'from members'),
      tile('Other discounts', money_(d.discounts), 'given at the counter')) : null,
    h('div', { class: 'stats' },
      tile('Members', d.members, `${d.joined} joined in this period`),
      tile('Active', d.active, 'bought a bouquet'),
      tile('Came back', d.repeat, d.members ? `${Math.round(d.repeat / d.members * 100)}% of members, all time` : ''),
      tile('Bouquets on cards', d.bouquets, d.active ? `${(d.bouquets / d.active).toFixed(1)} per active member` : ''),
      tile('Cards completed', d.completed),
      tile('Free bouquets given', d.given),
      tile('Waiting to claim', d.waiting.length, 'right now'),
      tile('One short of free', d.cards[d.needed - 1], 'right now')),
    h('div', { class: 'cols' },
      h('div', { class: 'card' }, h('h2', {}, 'Where members are'), bars(d.cards.map((n, i) => [i === d.needed ? 'Card full' : `${i} of ${d.needed}`, n]))),
      h('div', { class: 'card' }, h('h2', {}, 'Bouquets by month'), bars(d.months.map(x => [monthLabel(x.key), x.bouquets, `${x.bouquets} · ${x.joined} joined`]))),
      h('div', { class: 'card' }, h('h2', {}, 'Waiting to claim'), d.waiting.length ? d.waiting.map(p => person(p, `${p.phone} · since ${day(p.since)}`)) : h('p', { class: 'soft' }, 'No one right now.')),
      h('div', { class: 'card' }, h('h2', {}, 'Top members'), d.top.length ? d.top.map(p => person(p, `${p.bouquets} bouquets · ${p.visits} visits`)) : h('p', { class: 'soft' }, 'No visits in this period.'))));
}

// ---------- Catalog ----------
function editItem(item, parent) {
  let image = null;   // null = keep what is there
  const name = h('input', { required: true, maxlength: 60, value: item?.name });
  const price = h('input', { type: 'number', min: 1, step: 'any', inputmode: 'decimal', value: item?.price });
  const stamp = h('input', { type: 'checkbox', checked: item?.stamp });
  const preview = h('div', { class: 'preview' }, picture(item || { name: parent?.name || 'flower' }));
  const file = h('input', { type: 'file', accept: 'image/*', onchange: async e => {
    if (!e.target.files[0]) return;
    try { image = await smallPhoto(e.target.files[0]); preview.replaceChildren(h('img', { class: 'itemart', src: image, alt: '' })); } catch { toast(ERRORS.bad_image); }
  } });
  const under = parent || items.find(x => x.id === item?.parent_id);
  sheet(form([h('h2', {}, item ? 'Edit item' : parent ? `Add under ${parent.name}` : 'Add item'), preview,
    h('label', {}, 'Photo'), file,
    item?.image_v ? h('button', { type: 'button', class: 'link', onclick: () => { image = ''; preview.replaceChildren(drawing(name.value)); } }, 'Remove photo') : null,
    h('label', {}, 'Name'), name, h('label', {}, 'Usual price (₹, optional)'), price,
    under ? null : h('label', { class: 'check' }, stamp, h('span', {}, 'Counts as a bouquet on the loyalty card')),
    h('button', { class: 'wide' }, 'Save')], async () => {
    await call('a_save_item', { p_id: item?.id || null, p_name: name.value, p_parent: under?.id || null, p_price: price.value ? Number(price.value) : null, p_stamp: stamp.checked, p_image: image });
    closeSheet(); await catalogPage(under?.id);
  }),
  item && !item.parent_id ? h('button', { class: 'ghost wide', onclick: () => editItem(null, item) }, icon('plus'), 'Add a type') : null,
  item ? action('Delete this item', async () => {
    if (!confirm(`Delete "${item.name}"${kids(item.id).length ? ' and everything under it' : ''}?`)) return;
    await call('a_delete_item', { p_id: item.id }); closeSheet(); await catalogPage(under?.id);
  }, 'ghost wide') : null,
  h('button', { class: 'ghost wide', onclick: closeSheet }, 'Close'));
}

// Full-screen picture squares. Tap a group to open it.
async function catalogPage(open) {
  items = await call('a_catalog');
  const parent = items.find(i => i.id === open && kids(i.id).length);
  const list = parent ? kids(parent.id) : items.filter(i => !i.parent_id);
  page('Catalog', parent ? parent.name : 'Catalog', parent ? `${list.length} types` : 'What can go on a bill',
    parent ? h('button', { class: 'ghost back', onclick: () => catalogPage().catch(fail) }, '← All items') : null,
    h('div', { class: 'squares catalog' },
      list.map(i => h('div', { class: 'tilewrap' },
        h('button', { class: 'square pic', onclick: () => kids(i.id).length ? catalogPage(i.id).catch(fail) : editItem(i) },
          picture(i), h('b', {}, i.name), h('small', {}, [i.price && money_(i.price), kids(i.id).length && `${kids(i.id).length} types`, i.stamp && 'loyalty'].filter(Boolean).join(' · '))),
        h('button', { class: 'round ghost edit', 'aria-label': `Edit ${i.name}`, onclick: () => editItem(i) }, icon('edit', 16)))),
      h('button', { class: 'square plus', onclick: () => editItem(null, parent) }, icon('plus', 40), h('b', {}, parent ? `Add under ${parent.name}` : 'Add item'))),
    parent ? null : h('p', { class: 'soft' }, 'To add types under an item, tap its pencil, then "Add a type".'));
}

// ---------- Earnings and reports (boss) ----------
let month = null;
const monthName = key => new Date(key + '-01T00:00').toLocaleDateString('en-IN', { month: 'short' });
const monthLabel = key => new Date(key + '-01T00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const shift = (key, n) => { const [y, m] = key.split('-').map(Number); return isoDay(new Date(y, m - 1 + n, 1)).slice(0, 7); };
const short = v => v >= 100000 ? `₹${(v / 100000).toFixed(1)}L` : v >= 1000 ? `₹${(v / 1000).toFixed(1).replace('.0', '')}k` : `₹${Math.round(v)}`;

// Earnings above the line, expenses below; the open month is strongest.
function chart(months) {
  const max = Math.max(1, ...months.flatMap(m => [Number(m.earned), Number(m.spent)]));
  const bars = months.map((m, i) => {
    const x = 50 + i * 100, up = m.earned / max * 110, down = m.spent / max * 60, on = m.key === month;
    const label = (y, t) => { const el = svg('text', { x, y, 'text-anchor': 'middle' }); el.textContent = t; return el; };
    return svg('g', { class: 'bar' + (on ? ' on' : ''), onclick: null }, svg('rect', { x: x - 22, y: 135 - up, width: 44, height: Math.max(1, up), rx: 6, class: 'earn' }),
      svg('rect', { x: x - 22, y: 137, width: 44, height: Math.max(1, down), rx: 6, class: 'spend' }),
      m.earned > 0 ? label(127 - up, short(Number(m.earned))) : '', label(220, monthName(m.key)));
  });
  return svg('svg', { class: 'chart', viewBox: '0 0 600 226', role: 'img', 'aria-label': 'Earnings and expenses for six months' }, svg('line', { x1: 0, x2: 600, y1: 136, y2: 136, class: 'axis' }), ...bars);
}

// The admin's Money tab: only what was spent today. No sales, no totals.
async function spending() {
  const list = await call('a_my_expenses');
  page('Money', 'Expenses', 'Write down what was spent today',
    h('button', { class: 'wide', onclick: () => expenseSheet(spending) }, icon('plus'), 'Add expense'),
    list.length ? h('div', { class: 'card' }, h('h2', {}, 'You added today'), list.map(e => h('div', { class: 'row between line' },
      h('span', {}, `${e.category}${e.note ? ' · ' + e.note : ''}`), h('b', {}, money_(e.amount)))))
      : h('div', { class: 'card empty' }, h('p', { class: 'soft' }, 'Nothing added today yet.')));
}

function expenseSheet(after = () => reports(), onDay) {
  const date = h('input', { type: 'date', required: true, value: onDay || isoDay(new Date()) });
  const cat = h('select', {}, ['Flowers stock', 'Materials', 'Salary', 'Rent', 'Transport', 'Other'].map(x => h('option', {}, x)));
  const amount = h('input', { type: 'number', min: 1, step: 'any', inputmode: 'decimal', required: true });
  const note = h('input', { maxlength: 200 });
  sheet(form([h('h2', {}, 'Add expense'), h('label', {}, 'Amount (₹)'), amount, h('label', {}, 'For'), cat, ...(boss() ? [h('label', {}, 'Date'), date] : []), h('label', {}, 'Note'), note, h('button', { class: 'wide' }, 'Save')], async () => {
    await call('a_add_expense', { p_date: date.value, p_category: cat.value, p_amount: Number(amount.value), p_note: note.value });
    closeSheet(); toast('Saved'); await after();
  }), h('button', { class: 'ghost wide', onclick: closeSheet }, 'Close'));
}

const REPORTS = [['sales', 'Bills'], ['items', 'Items sold'], ['profit', 'Profit'], ['expenses', 'Expenses'],
  ['customers', 'Customers'], ['occasions', 'Occasions'], ['free', 'Free bouquets'], ['cancelled', 'Cancelled bills']];
function downloadSheet() {
  const [y, m] = month.split('-').map(Number);
  const range = [`${month}-01`, isoDay(new Date(y, m, 0))];
  const get = async (kind, type) => {
    const r = await call('a_report', { p_kind: kind, p_from: range[0], p_to: range[1] });
    if (!r.rows.length) return toast('Nothing to export for this month.');
    const rows = [r.cols, ...r.rows.map(x => r.cols.map(c => x[c] ?? ''))];
    saveFile(`shop-${kind}-${month}.${type}`, type === 'csv' ? csv(rows) : xlsx(rows));
  };
  sheet(h('h2', {}, `Download · ${monthLabel(month)}`), h('p', { class: 'soft' }, 'Customers and Occasions include everyone.'),
    REPORTS.map(([kind, label]) => h('div', { class: 'row item' }, h('b', { class: 'grow' }, label), action('CSV', () => get(kind, 'csv'), 'ghost'), action('Excel', () => get(kind, 'xlsx')))),
    h('button', { class: 'ghost wide', onclick: closeSheet }, 'Close'));
}

async function reports() {
  month ||= isoDay(new Date()).slice(0, 7);
  const d = await call('a_money', { p_month: month + '-01' });
  const now = d.months[5], before = d.months[4];
  const profit = now.earned - now.spent, diff = profit - (before.earned - before.spent);
  const stat = (label, value, note, lead) => h('div', { class: 'card stat' + (lead ? ' lead' : '') }, h('span', {}, label), h('b', {}, money_(value)), h('small', {}, note));
  const top = Math.max(1, ...d.items.map(i => i.amount));
  const byType = Object.entries(d.list.reduce((o, e) => (o[e.category] = (o[e.category] || 0) + Number(e.amount), o), {})).sort((a, b) => b[1] - a[1]);
  const ranked = (rows, max) => rows.map(([label, value]) => h('div', { class: 'rank' }, h('div', { class: 'row between' }, h('span', {}, label), h('b', {}, money_(value))), h('i', { style: `width:${value / max * 100}%` })));
  const go = n => { month = shift(month, n); reports().catch(fail); };

  page('Reports', 'Reports', 'Earnings and expenses',
    h('div', { class: 'row between monthnav' }, h('button', { class: 'round ghost', 'aria-label': 'Previous month', onclick: () => go(-1) }, '‹'), h('h2', {}, monthLabel(month)), h('button', { class: 'round ghost', 'aria-label': 'Next month', onclick: () => go(1) }, '›')),
    h('div', { class: 'choice' }, h('button', { onclick: expenseSheet }, icon('plus'), 'Add expense'), h('button', { class: 'ghost', onclick: downloadSheet }, 'Download')),
    action('Download full backup', backup, 'ghost wide'),
    h('div', { class: 'stats' },
      stat('Profit', profit, `${diff >= 0 ? '+' : '−'}${money_(Math.abs(diff))} vs ${monthName(before.key)}`, true),
      stat('Received', now.earned, `${now.bills} bill${now.bills === 1 ? '' : 's'}`),
      stat('Expenses', now.spent, `${d.list.length} entries`),
      stat('Pending', d.pending, 'unpaid, all months')),
    h('div', { class: 'cols' },
      h('div', { class: 'card' }, h('h2', {}, 'Last six months'), chart(d.months), h('p', { class: 'soft' }, 'Above the line: money received. Below: expenses.')),
      h('div', { class: 'card' }, h('h2', {}, 'Best sellers'), d.items.length ? ranked(d.items.map(i => [`${i.name} × ${i.qty}`, i.amount]), top) : h('p', { class: 'soft' }, 'No bills this month.')),
      h('div', { class: 'card' }, h('h2', {}, 'How they paid'), Object.keys(d.payments).length ? ranked(Object.entries(d.payments), Math.max(1, ...Object.values(d.payments))) : h('p', { class: 'soft' }, 'No payments yet.')),
      h('div', { class: 'card' }, h('h2', {}, 'Expenses by type'), byType.length ? ranked(byType, byType[0][1]) : h('p', { class: 'soft' }, 'No expenses this month.'),
        d.list.map(e => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('h3', {}, e.note || e.category), h('div', { class: 'soft' }, `${day(e.on_date)} · ${e.category}`)), h('b', {}, money_(e.amount)),
          action('✕', async () => { if (confirm('Delete this expense?')) { await call('a_delete_expense', { p_id: e.id }); await reports(); } }, 'round ghost'))))));
}

// ---------- Money: one day at a time (boss) ----------
let moneyDay = null;
async function money() {
  moneyDay ||= isoDay(new Date());
  const d = await call('a_day', { p_day: moneyDay });
  const cash = Number(d.cash) + Number(d.collected_cash), upi = Number(d.upi) + Number(d.collected_upi), received = cash + upi;
  const spent = d.expenses.reduce((n, e) => n + Number(e.amount), 0);
  const stat = (label, value, note, lead) => h('div', { class: 'card stat' + (lead ? ' lead' : '') }, h('span', {}, label), h('b', {}, money_(value)), note ? h('small', {}, note) : null);
  const step = n => { const t = new Date(moneyDay + 'T00:00'); t.setDate(t.getDate() + n); moneyDay = isoDay(t); open_(money); };
  const date = h('input', { type: 'date', value: moneyDay, 'aria-label': 'Day', max: isoDay(new Date()), onchange: e => { if (e.target.value) { moneyDay = e.target.value; open_(money); } } });
  page('Money', 'Money', moneyDay === isoDay(new Date()) ? 'Today' : day(moneyDay),
    h('div', { class: 'row monthnav' }, h('button', { class: 'round ghost', 'aria-label': 'Previous day', onclick: () => step(-1) }, '‹'), h('div', { class: 'grow' }, date),
      h('button', { class: 'round ghost', 'aria-label': 'Next day', onclick: () => step(1) }, '›')),
    h('div', { class: 'stats' },
      stat('Received', received, `${d.bills} bill${d.bills === 1 ? '' : 's'}, billed ${money_(d.billed)}`, true),
      stat('Cash', cash, Number(d.collected_cash) ? `incl. ${money_(d.collected_cash)} collected` : ''),
      stat('UPI', upi, Number(d.collected_upi) ? `incl. ${money_(d.collected_upi)} collected` : ''),
      stat('Expenses', spent, `${d.expenses.length} entr${d.expenses.length === 1 ? 'y' : 'ies'}`),
      stat('In hand', received - spent, 'received minus expenses'),
      stat('Still to collect', d.owed_total, `${money_(d.pending_today)} from this day's bills`)),
    h('div', { class: 'cols' },
      h('div', { class: 'card' }, h('h2', {}, 'Pending payments'), h('p', { class: 'soft' }, 'Every bill with money still to collect, any date.'),
        d.owed.length ? d.owed.map(o => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('h3', {}, o.client_name), h('div', { class: 'soft' }, `${billNo(o.no)} · ${day(o.created_at)}`)),
          h('b', {}, money_(o.pending)),
          h('button', { class: 'ghost', onclick: () => settleSheet({ id: o.id, no: o.no, client_name: o.client_name, pay_pending: o.pending }, () => open_(money)) }, 'Collect'),
          o.client_phone ? h('a', { class: 'btn wa round', 'aria-label': `Remind ${o.client_name}`, target: '_blank', rel: 'noopener',
            href: waLink(o.client_phone, `Hi ${o.client_name}! 🌸 A small reminder: ${money_(o.pending)} is still pending for bill ${billNo(o.no)} at ${me.shop}. Thank you!`) }, icon('chat', 18)) : null))
          : h('p', { class: 'soft' }, 'Nobody owes anything.')),
      h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h2', {}, 'Expenses'), h('button', { class: 'ghost', onclick: () => expenseSheet(() => open_(money), moneyDay) }, icon('plus'), 'Add')),
        d.expenses.length ? d.expenses.map(e => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('h3', {}, e.note || e.category), h('div', { class: 'soft' }, e.category)), h('b', {}, money_(e.amount)),
          action('✕', async () => { if (confirm('Delete this expense?')) { await call('a_delete_expense', { p_id: e.id }); await money(); } }, 'round ghost')))
          : h('p', { class: 'soft' }, 'No expenses on this day.')),
      d.advances?.length ? h('div', { class: 'card' }, h('h2', {}, 'Booking advances this day'),
        d.advances.map(a => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('h3', {}, a.who), h('div', { class: 'soft' }, how(Number(a.cash), Number(a.upi)))),
          h('b', {}, money_(Number(a.cash) + Number(a.upi)))))) : null,
      h('div', { class: 'card' }, h('h2', {}, 'Bills of the day'),
        d.invoices.length ? d.invoices.map(i => h('button', { class: 'item', onclick: () => open_(() => invoiceView(i)) }, h('div', { class: 'grow' }, h('h3', {}, `${billNo(i.no)} · ${i.client_name}`),
          h('div', { class: 'soft' }, i.voided_at ? 'Cancelled' : payText(i))), h('b', {}, money_(i.total)))) : h('p', { class: 'soft' }, 'No bills on this day.'))));
}

// ---------- Backup and activity (boss) ----------
async function backup() {
  const data = await call('a_backup');
  const files = [['backup.json', JSON.stringify(data)]];
  for (const [table, rows] of Object.entries(data)) {
    if (!rows.length) continue;
    const cols = Object.keys(rows[0]);
    const cell = v => v !== null && typeof v === 'object' ? JSON.stringify(v) : v ?? '';
    files.push([`${table}.csv`, await csv([cols, ...rows.map(r => cols.map(k => cell(r[k])))]).text()]);
  }
  saveFile(`shop-backup-${isoDay(new Date())}.zip`, zip(files));
  me.backup_due = false;
  toast('Backup downloaded. Keep it somewhere private.');
}

const ACTIONS = { undo: 'Undid a bill', void_bill: 'Cancelled a bill', reset_pin: 'Reset a PIN', discount: 'Gave a discount',
  verify: 'Confirmed a customer', catalog_add: 'Added a catalog item', catalog_edit: 'Changed a catalog item', catalog_delete: 'Deleted a catalog item', backup: 'Downloaded a backup' };
function detail(x) {
  if (x.action === 'discount') return `${money_(x.after.discount)} off · total ${money_(x.after.total)}`;
  if (x.action === 'void_bill') return `${money_(x.before.total)} · stamps ${x.after.stamps_taken_back ? 'taken back' : 'unchanged'}`;
  if (x.action === 'catalog_edit' && !x.after.picture_changed) return `${x.before.name} ${x.before.price ? money_(x.before.price) : ''} → ${x.after.name} ${x.after.price ? money_(x.after.price) : ''}`;
  if (x.action === 'catalog_add') return x.after.name;
  if (x.after?.picture_changed) return x.after.name + ' · new picture';
  if (x.action === 'catalog_delete') return x.before.map(i => i.name).join(', ');
  return '';
}

async function activity() {
  const list = await call('a_activity');
  page('Activity', 'Activity', 'Last 200 sensitive actions', h('div', { class: 'card' },
    list.length ? list.map(x => h('div', { class: 'item' }, h('div', { class: 'grow' },
      h('h3', {}, `${ACTIONS[x.action] || x.action}${x.bill ? ' ' + x.bill : ''}`),
      h('div', { class: 'soft' }, [x.customer, detail(x), x.reason && `“${x.reason}”`].filter(Boolean).join(' · ')),
      h('div', { class: 'soft' }, `${x.staff_name} · ${time(x.at)}`)))) : h('p', { class: 'soft' }, 'Nothing yet.')));
}

// ---------- WhatsApp ----------
const waLink = (phone, text) => `https://wa.me/91${phone}?text=${encodeURIComponent(text)}`;
const fill = (body, vars) => body.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
// Bills and receipts go as the PDF itself: the phone's share sheet opens, pick WhatsApp and the customer.
// Inside the Android app (window.Capacitor), the chat opens with the PDF attached; staff only tap WhatsApp's Send.
const inApp = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
const fileToBase64 = f => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(f); });
const waPdfButton = (label, phone, pdf) => h('button', { class: 'wa wide', onclick: async () => {
  if (inApp()) {
    try { await window.Capacitor.registerPlugin('WaSend').send({ phone: '91' + phone, name: pdf.name, data: await fileToBase64(pdf) }); return; }
    catch { toast('Could not open WhatsApp. Is it installed?'); return; }
  }
  try {
    if (navigator.canShare && navigator.canShare({ files: [pdf] })) { await navigator.share({ files: [pdf] }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  saveFile(pdf.name, pdf); toast('PDF saved. Attach it in the WhatsApp chat.');
  window.open(`https://wa.me/91${phone}`, '_blank', 'noopener');
} }, label);
const waButton = (label, phone, text, after) => h('a', { class: 'btn wa wide', href: waLink(phone, text), target: '_blank', rel: 'noopener', onclick: after }, label);

const WELCOME = {
  en: (n, s, l) => `Hi ${n}! Welcome to ${s}. Set your PIN and see your bouquet card: ${l}`,
  hi: (n, s, l) => `नमस्ते ${n}! ${s} में आपका स्वागत है। अपना PIN बनाएँ और अपना गुलदस्ता कार्ड देखें: ${l}`,
  mr: (n, s, l) => `नमस्कार ${n}! ${s} मध्ये स्वागत. तुमचा PIN ठरवा आणि तुमचे कार्ड पहा: ${l}`
};
const welcomeButton = (c, code) => waButton('Send PIN link on WhatsApp', c.phone, WELCOME[c.lang](c.name, me.shop, `${location.origin}/#setup=${code}`));

function register() {
  const name = h('input', { required: true, maxlength: 60 });
  const phone = h('input', { type: 'tel', inputmode: 'numeric', required: true, maxlength: 14 });
  const lang = h('select', {}, h('option', { value: 'en' }, 'English'), h('option', { value: 'hi' }, 'हिंदी'), h('option', { value: 'mr' }, 'मराठी'));
  const consent = h('input', { type: 'checkbox' });
  page('New', 'New customer', 'Register at the counter', form([
    h('label', {}, 'Name'), name, h('label', {}, 'Mobile number'), phone,
    h('label', {}, 'Language'), lang, h('label', { class: 'check' }, consent, h('span', {}, 'Customer agrees to receive offers')),
    h('button', { class: 'wide' }, 'Register')
  ], async () => {
    const r = await call('a_register', { p_name: name.value, p_phone: phone.value, p_consent: consent.checked, p_lang: lang.value });
    await customer(r.id, r.setup);
  }));
}

// ---------- One customer ----------
async function customer(id, setupCode, scanned) {
  const [c, templates, past] = await Promise.all([call('a_customer', { p_id: id }), call('a_templates'), call('a_history', { p_id: id })]);
  const again = () => customer(id, undefined, scanned);
  const extra = h('div', {});
  if (setupCode) extra.append(welcomeButton(c, setupCode));
  const ready = templates.find(x => x.key === 'reward_ready' && x.lang === c.lang);
  const full = c.rewards.length > 0;

  page('Counter', c.name, `${c.code} · ${c.phone} · ${c.visits} visit${c.visits === 1 ? '' : 's'}`, h('div', { class: 'cols' },
    h('div', {},
      c.verified ? null : confirmCard(c, again),
      h('div', { class: 'card center' },
        h('div', { class: 'count' }, String(c.stamps), h('small', {}, ` / ${c.needed} bouquets`)),
        h('div', { class: 'segments' }, [...Array(c.needed)].map((_, i) => h('i', { class: i < c.stamps ? 'on' : '', style: `--i:${i}` }))),
        h('p', { class: 'soft' }, `${c.lifetime} bouquets earned so far`),
        c.upcoming.map(o => h('p', { class: 'card banner' }, `${o.label} on ${day(o.date)}`)), extra,
        h('button', { class: 'wide', onclick: () => { draft = fresh(); billFor(id, null, scanned).catch(fail); } }, icon('bill'), 'New bill')),
      full ? h('div', { class: 'card banner' }, h('h2', {}, 'Card complete'),
        h('p', {}, `The next bouquet is FREE (up to ₹${me.free_cap}). Put it on a bill to start a new cycle.`),
        ready && waButton('WhatsApp: reward ready', c.phone, fill(ready.body, { name: c.name, shop: me.shop }))) : null),
    h('div', {},
      h('div', { class: 'card stat lead' }, h('span', {}, 'Total spent'), h('b', {}, money_(past.spent)), h('small', {}, `${past.orders.length} order${past.orders.length === 1 ? '' : 's'}`)),
      c.occasions.length ? h('div', { class: 'card' }, h('h2', {}, 'Special dates'),
        c.occasions.map(o => h('div', { class: 'row between line' }, h('span', {}, o.who ? `${o.label} · ${o.who}` : o.label),
          h('b', {}, new Date(2000, (o.month || 1) - 1, o.day || 1).toLocaleDateString('en-IN', o.day ? { day: 'numeric', month: 'short' } : { month: 'long' }))))) : null,
      h('div', { class: 'card' }, h('h2', {}, 'Past orders'),
        past.orders.length ? past.orders.map(o => h('button', { class: 'item', onclick: () => open_(async () => invoiceView(await call('a_invoice', { p_id: o.id }))) },
          h('div', { class: 'grow' }, h('h3', {}, `${billNo(o.no)} · ${day(o.created_at)}`),
            h('div', { class: 'soft' }, o.lines.map(l => `${l.name} × ${l.qty}`).join(', ')), o.pay_pending > 0 ? h('div', { class: 'due' }, `Owes ${money_(o.pay_pending)}`) : null),
          h('b', {}, money_(o.total)))) : h('p', { class: 'soft' }, 'No orders yet.')),
      c.purchases.length ? h('div', { class: 'card' }, h('h2', {}, 'Recent'),
        c.purchases.map((p, i) => h('div', { class: 'row' },
          h('div', { class: 'grow' }, `${p.prices.map(x => '₹' + x).join(', ')}${p.free ? ` · ${p.free} free` : ''}`, h('div', { class: 'soft' }, `${time(p.created_at)} ${p.by_name}`)),
          i === 0 && p.can_undo ? action('Undo', async () => {
            const why = askReason('Why undo this? Its bill is cancelled too.');
            if (!why) return;
            await call('a_undo', { p_purchase: p.id, p_reason: why }); await again();
          }, 'ghost') : null))) : null,
      !c.has_pin ? action('New PIN link for WhatsApp', async () => extra.replaceChildren(welcomeButton(c, await call('a_setup_link', { p_id: id }))), 'ghost wide') : null,
      action('Reset PIN', async () => {
        if (!confirm(`Reset ${c.name}'s PIN?`)) return;
        const pin = await call('a_reset_pin', { p_id: id });
        alert(`Temporary PIN: ${pin}\nTell the customer. They must change it at next login.`);
      }, 'ghost wide'))));
}

async function start() {
  if (!CONFIG.url || !CONFIG.key) return app.replaceChildren(h('div', { class: 'card' }, 'Setup pending: add your Supabase URL and key to config.js'));
  if (!auth) return loginScreen();
  app.replaceChildren(skeleton());
  try { me = await call('a_me'); }
  catch (e) {
    if (e.message === 'offline') return app.replaceChildren(h('div', { class: 'card empty' }, h('p', {}, 'No internet.'), h('button', { class: 'wide', onclick: start }, 'Try again')));
    fail(e); return signOut();
  }
  counter();
}
netStatus();
start();
