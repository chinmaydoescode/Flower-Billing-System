// Drawn pictures for catalog items that have no photo yet.
function svg(tag, attrs, ...kids) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...kids);
  return el;
}
const petals = (n, color, dist, rx, ry, turn = 0) => [...Array(n)].map((_, i) =>
  svg('ellipse', { cx: 0, cy: -dist, rx, ry, fill: color, transform: `rotate(${turn + i * 360 / n})` }));
const dot = (x, y, r, fill) => svg('circle', { cx: x, cy: y, r, fill });
const head = (x, y, s, kids) => svg('g', { transform: `translate(${x} ${y}) scale(${s})` }, ...kids);
const stem = d => svg('path', { d, stroke: '#2f7a4c', 'stroke-width': 3.5, fill: 'none', 'stroke-linecap': 'round' });
const leafAt = (x, y, turn) => svg('path', { d: 'M0 0C10-14 28-13 36 0C26 12 9 11 0 0Z', fill: '#4f9a6b', transform: `translate(${x} ${y}) rotate(${turn})` });

const BLOOMS = {
  rose: () => [...petals(6, '#a80f3c', 19, 17, 19), ...petals(5, '#cf1b4f', 11, 13, 15, 36), dot(0, 0, 13, '#e2366a'), svg('path', { d: 'M-7 1C-6-9 9-8 7 1C6 8-3 7-3 1C-2-3 3-2 2 1', stroke: '#8c0c32', 'stroke-width': 2, fill: 'none' })],
  jasmine: () => [...petals(5, '#fffdf4', 17, 10, 19), ...petals(5, '#f4efd9', 9, 6, 11, 36), dot(0, 0, 6, '#e8c14b')],
  marigold: () => [...petals(16, '#e76f00', 25, 7, 11), ...petals(14, '#f58a07', 18, 7, 11, 12), ...petals(12, '#ffa524', 11, 6, 10), dot(0, 0, 9, '#f58a07')],
  lily: () => [...petals(3, '#f8b4cb', 24, 11, 28), ...petals(3, '#fdd5e2', 22, 9, 26, 60), dot(0, 0, 6, '#f2c94c'), dot(8, -12, 3, '#8a3b12'), dot(-9, -10, 3, '#8a3b12'), dot(2, 13, 3, '#8a3b12')],
  orchid: () => [...petals(3, '#9b4fc0', 20, 12, 22), ...petals(2, '#c07ad8', 18, 19, 15, 90), dot(0, 8, 11, '#6d1f8f'), dot(0, 3, 5, '#ffd76a')],
  gerbera: () => [...petals(20, '#ef3f6b', 23, 4.5, 17), ...petals(16, '#ff7896', 14, 3.5, 11, 9), dot(0, 0, 10, '#6b3a12'), dot(0, 0, 5, '#f2b134')],
  flower: () => [...petals(7, '#c2105a', 19, 13, 19), ...petals(6, '#e6407a', 11, 10, 14, 25), dot(0, 0, 10, '#ffd76a')]
};
const wrap = () => [svg('path', { d: 'M26 62L60 80L94 62L72 112H48Z', fill: '#f4d3bb' }), svg('path', { d: 'M26 62L60 80L54 112H48Z', fill: '#e9bfa2' }),
  svg('path', { d: 'M60 90C46 80 44 102 60 93C76 102 74 80 60 90M58 94L52 108M62 94L68 108', stroke: '#c2105a', 'stroke-width': 3.5, fill: '#e6407a', 'stroke-linecap': 'round' })];

function drawing(name) {
  const n = name.toLowerCase(), key = Object.keys(BLOOMS).find(k => n.includes(k)) || (n.includes('mogra') ? 'jasmine' : null);
  let kids;
  if (n.includes('tuberose')) {
    kids = [stem('M60 112L62 34'), leafAt(60, 100, 215), leafAt(60, 96, -35),
      ...[[62, 22, .2], [50, 36, .24], [73, 40, .24], [52, 54, .27], [74, 60, .27], [60, 72, .3]].map(([x, y, s]) => head(x, y, s * 1.4, BLOOMS.jasmine()))];
  } else if (n.includes('varmala') || n.includes('garland')) {
    kids = [...Array(26)].map((_, i) => {
      const a = i / 26 * Math.PI * 2 - Math.PI / 2;
      return head(60 + 38 * Math.cos(a), 57 + 44 * Math.sin(a), .2, i % 3 ? BLOOMS.rose() : BLOOMS.jasmine());
    }).concat([stem('M60 101L60 108'), head(60, 108, .26, BLOOMS.marigold())]);
  } else if (n.includes('bouquet')) {
    const custom = n.includes('custom');
    kids = [stem('M60 90L36 40'), stem('M60 90L60 28'), stem('M60 90L86 40'), leafAt(52, 70, 205), leafAt(68, 70, -25),
      head(36, 42, .55, custom ? BLOOMS.orchid() : BLOOMS.rose()), head(86, 42, .55, custom ? BLOOMS.marigold() : BLOOMS.flower()), head(60, 28, .6, custom ? BLOOMS.gerbera() : BLOOMS.rose()), ...wrap(),
      ...(custom ? [dot(100, 20, 13, '#1f6844'), svg('path', { d: 'M100 13v14M93 20h14', stroke: '#fff', 'stroke-width': 3, 'stroke-linecap': 'round' })] : [])];
  } else if (n === 'flowers') {
    kids = [leafAt(56, 86, 200), leafAt(64, 86, -20), head(40, 46, .8, BLOOMS.rose()), head(82, 48, .72, BLOOMS.marigold()), head(60, 80, .72, BLOOMS.gerbera())];
  } else {
    kids = [stem('M60 62Q56 90 60 114'), leafAt(58, 96, 200), leafAt(60, 90, -30), head(60, 50, 1.05, BLOOMS[key || 'flower']())];
  }
  return svg('svg', { viewBox: '0 0 120 120', class: 'itemart', 'aria-hidden': 'true' }, ...kids);
}

// Uploaded photos are fetched one by one, only when their tile is on screen.
const thumbs = new Map(), waiting = new Map();
const onScreen = new IntersectionObserver(seen => seen.forEach(async e => {
  if (!e.isIntersecting) return;
  onScreen.unobserve(e.target);
  const item = waiting.get(e.target);
  waiting.delete(e.target);
  try {
    const data = await call('a_catalog_image', { p_id: item.id });
    thumbs.set(item.id + item.image_v, data);
    e.target.src = data;
  } catch { e.target.replaceWith(drawing(item.name)); }
}));
function picture(item) {
  if (!item.image_v) return drawing(item.name);
  const img = h('img', { class: 'itemart', alt: '' });
  if (thumbs.has(item.id + item.image_v)) img.src = thumbs.get(item.id + item.image_v);
  else { waiting.set(img, item); onScreen.observe(img); }
  return img;
}

// Make an uploaded photo a tiny square (the database accepts at most 30 KB).
async function smallPhoto(file) {
  const img = await createImageBitmap(file);
  const side = Math.min(img.width, img.height), c = h('canvas', { width: 240, height: 240 });
  c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 240, 240);
  for (let q = .8; q > .2; q -= .1) {
    let out = c.toDataURL('image/webp', q);
    if (!out.startsWith('data:image/webp')) out = c.toDataURL('image/jpeg', q);   // Safari cannot write WebP
    if (out.length < 39000) return out;
  }
  throw new Error('bad_image');
}

// A reference photo for a booking: up to 560 px on the long side, a JPEG under about 85 KB.
async function bookingPhoto(file) {
  const img = await createImageBitmap(file), k = Math.min(1, 560 / Math.max(img.width, img.height));
  const c = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  for (let q = .85; q > .25; q -= .1) {
    const out = c.toDataURL('image/jpeg', q);
    if (out.length < 115000) return out;
  }
  throw new Error('bad_image');
}
