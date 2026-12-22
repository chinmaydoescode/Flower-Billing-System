// Small helpers shared by the customer and admin pages.
const $ = (s, el = document) => el.querySelector(s);

// Build an element. Text is always added as text, never as HTML, so names can't inject code.
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style' && v) el.style.cssText = v;   // style="" attributes are blocked by our security rules
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter(x => x !== null && x !== undefined && x !== false));
  return el;
}

localStorage.removeItem('fb_testmode');   // test mode is gone: clear the old switch on phones that had it

// Call one database function.
async function rpc(name, args = {}, jwt) {
  const headers = { apikey: CONFIG.key, 'Content-Type': 'application/json' };
  if (jwt) headers.Authorization = 'Bearer ' + jwt;
  let res;
  try {
    res = await fetch(`${CONFIG.url}/rest/v1/rpc/${name}`, { method: 'POST', headers, body: JSON.stringify(args) });
  } catch { throw new Error('offline'); }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { throw new Error('error'); }
  if (!res.ok) throw new Error(data?.message || 'error');
  if (data && data.error) throw new Error(data.error);
  return data;
}

// Load a library only when a screen needs it.
const loaded = {};
function loadScript(src) {
  return loaded[src] ||= new Promise((ok, fail) => {
    const s = h('script', { src });
    s.onload = ok;
    s.onerror = () => { delete loaded[src]; s.remove(); fail(new Error('offline')); };
    document.head.append(s);
  });
}

function toast(msg) {
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 3500);
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// Line icons, drawn in code so there is nothing to download.
const ICONS = {
  home: 'M3 11l9-7 9 7M5 10v10h5v-6h4v6h5V10',
  gift: 'M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7C9 7 7 6 7 4.5S9.5 2.500 12 7c2.500-4.500 5-4 5-2.500S15 7 12 7',
  heart: 'M12 20S3 14.5 3 8.8C3 6 5 4.500 7.500 4.500c2 0 3.500 1.200 4.500 2.700 1-1.500 2.500-2.700 4.500-2.700C19 4.500 21 6 21 8.800 21 14.500 12 20 12 20z',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-4 4-6 8-6s8 2 8 6',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h3v3h-3zM20 14v.01M20 17v3h-3M14 20v.01',
  globe: 'M12 21a9 9 0 100-18 9 9 0 000 18zM3 12h18M12 3c3 2.500 3 15.500 0 18M12 3c-3 2.500-3 15.500 0 18',
  help: 'M12 21a9 9 0 100-18 9 9 0 000 18zM9.500 9.500a2.500 2.500 0 115 .5c-.5 1.500-2.500 1.500-2.500 3.500M12 17v.01',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.500 6.500l4 4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  scan: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M4 12h16',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM16.500 16.500L21 21',
  plus: 'M12 5v14M5 12h14',
  bell: 'M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4',
  people: 'M9 11a3.500 3.500 0 100-7 3.500 3.500 0 000 7zM2.500 20c0-3.500 3-5.500 6.500-5.500s6.500 2 6.500 5.500M16 4.500a3.500 3.500 0 010 6.500M18 14.800c2 .8 3.500 2.500 3.500 5.200',
  sliders: 'M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4',
  logout: 'M10 4H4v16h6M15 8l4 4-4 4M19 12H9',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  phone: 'M7 3h10v18H7zM11 18h2',
  check: 'M5 13l4 4L19 7',
  down: 'M12 4v15M6 13l6 6 6-6',
  chat: 'M4 20l1.500-4.500A8 8 0 1112 20a8 8 0 01-3.700-.9zM9 9.500c0 3 2.500 5.500 5.500 5.500',
  bill: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  rupee: 'M7 5h10M7 9h10M7 13h3c5 0 5-8 0-8M7 13l7 7',
  chart: 'M4 20h16M7 17v-6M12 17V6M17 17v-9',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v5M16 3v5',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  more: 'M5 12h.01M12 12h.01M19 12h.01'
};
function icon(name, size = 22) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const attrs = { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

// Screen readers need each label tied to its box.
let labelId = 0;
new MutationObserver(() => document.querySelectorAll('label:not([for])').forEach(l => {
  const next = l.nextElementSibling;
  const box = next?.matches('input, select, textarea') ? next : next?.querySelector('input, select, textarea');
  if (box && !l.contains(box)) l.htmlFor = box.id ||= 'f' + ++labelId;
})).observe(document.body, { childList: true, subtree: true });

// A strip at the top while there is no internet.
let offlineText = () => 'No internet.';
function netStatus() {
  $('.offline')?.remove();
  if (!navigator.onLine) document.body.append(h('div', { class: 'offline', role: 'status' }, offlineText()));
}
addEventListener('online', netStatus);
addEventListener('offline', netStatus);

// Grey boxes while a screen is loading.
const skeleton = () => h('div', { class: 'skeleton', 'aria-label': 'Loading', role: 'status' }, h('i'), h('i'), h('i'));
