// The invoice as a PDF: drawn on a canvas (so Hindi and ₹ come out right), then wrapped in a PDF file.
async function loadPhotos(list) {
  const out = [];
  for (const src of list || []) { const img = new Image(); img.src = src; try { await img.decode(); out.push(img); } catch {} }
  return out;
}
// A UPI payment QR for the remaining amount, drawn crisp from the code's squares.
async function remainingQr(amount, note) {
  if (!CONFIG.upi || !(Number(amount) > 0)) return null;
  try { return { q: await qrMatrix(upiLink(amount, note)), amount }; } catch { return null; }
}
function drawUpiQr(g, upi, y, text, rs) {
  const n = upi.q.getModuleCount(), size = 300, cell = size / (n + 8), x0 = 80;
  g.fillStyle = '#fff'; g.fillRect(x0, y, size, size);
  g.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (upi.q.isDark(r, c)) g.fillRect(x0 + (c + 4) * cell, y + (r + 4) * cell, cell + .5, cell + .5);
  text('Scan to pay the remaining', x0 + size + 40, y + 110, 30, '#756a6e');
  text(rs(upi.amount), x0 + size + 40, y + 175, 56, '#b8124c', 'left', 600);
  text('with any UPI app. The amount is filled in.', x0 + size + 40, y + 225, 26, '#756a6e');
  text('UPI ID: ' + CONFIG.upi, x0 + size + 40, y + 265, 26, '#756a6e');
}
// Photos in a grid, two across. Each sits in a 520 x 420 box, whole and not stretched.
const photoRows = pics => Math.ceil(pics.length / 2);
function drawPhotos(g, pics, y) {
  pics.forEach((img, i) => {
    const k = Math.min(520 / img.width, 420 / img.height), w = img.width * k, h2 = img.height * k;
    g.drawImage(img, 80 + (i % 2) * 560, y + 20 + Math.floor(i / 2) * 440, w, h2);
  });
}

async function invoicePdf(inv, shop) {
  const pics = await loadPhotos(inv.photos), upi = inv.voided_at ? null : await remainingQr(inv.pay_pending, billNo(inv.no));
  const W = 1240, H = Math.max(1754, 1000 + inv.lines.length * 62 + (upi ? 380 : 0) + (inv.note ? 40 * Math.ceil(String(inv.note).length / 45) + 90 : 0) + (pics.length ? photoRows(pics) * 440 + 110 : 0));
  const c = h('canvas', { width: W, height: H }), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  const logo = new Image(); logo.src = '/logo.svg';
  try { await logo.decode(); g.drawImage(logo, 80, 70, 350, 183); } catch {}
  const text = (s, x, y, size = 30, color = '#2a2225', align = 'left', weight = 400, max) => {
    g.font = `${weight} ${size}px Poppins, 'Noto Sans Devanagari', sans-serif`; g.fillStyle = color; g.textAlign = align; g.fillText(s, x, y, max);
  };
  const rule = (y, color = '#e9e3de') => { g.fillStyle = color; g.fillRect(80, y, W - 160, 2); };
  const rs = n => '₹' + Number(n).toLocaleString('en-IN');
  text('INVOICE', W - 80, 120, 52, '#b8124c', 'right', 600);
  text(billNo(inv.no), W - 80, 170, 32, '#2a2225', 'right', 600);
  text(new Date(inv.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }), W - 80, 215, 28, '#756a6e', 'right');
  text('Billed to', 80, 340, 26, '#756a6e');
  text(inv.client_name, 80, 385, 36, '#2a2225', 'left', 600, 800);
  if (inv.client_phone) text(inv.client_phone, 80, 428, 30, '#756a6e');
  let y = 510;
  text('Item', 80, y, 26, '#756a6e'); text('Qty', 780, y, 26, '#756a6e', 'right'); text('Price', 960, y, 26, '#756a6e', 'right'); text('Amount', W - 80, y, 26, '#756a6e', 'right');
  rule(y + 20, '#2a2225');
  for (const l of inv.lines) {
    y += 62;
    text(l.name, 80, y, 30, '#2a2225', 'left', 400, 620); text(String(l.qty), 780, y, 30, '#2a2225', 'right'); text(rs(l.price), 960, y, 30, '#2a2225', 'right'); text(rs(l.qty * l.price), W - 80, y, 30, '#2a2225', 'right');
    rule(y + 20);
  }
  const extra = (label, value) => { y += 60; text(label, 960, y, 30, '#756a6e', 'right'); text(value, W - 80, y, 30, '#2a2225', 'right'); };
  if (inv.discount > 0) extra('Free bouquet', '- ' + rs(inv.discount));
  if (inv.extra_discount > 0) extra('Discount', '- ' + rs(inv.extra_discount));
  y += 90; text('Total', 960, y, 38, '#2a2225', 'right', 600); text(rs(inv.total), W - 80, y, 46, '#b8124c', 'right', 600);
  if (inv.voided_at) extra('Payment', 'CANCELLED'); else for (const [k, v] of payLines(inv)) extra(k, v);
  if (inv.note) {   // the booking note, wrapped over as many lines as it needs
    y += 70; text('Note', 80, y, 26, '#756a6e');
    let line = '';
    for (const word of String(inv.note).split(/\s+/)) {
      g.font = "400 28px Poppins, 'Noto Sans Devanagari', sans-serif";
      if (line && g.measureText(line + ' ' + word).width > W - 160) { y += 40; text(line, 80, y, 28); line = word; } else line = line ? line + ' ' + word : word;
    }
    y += 40; text(line, 80, y, 28);
  }
  if (pics.length) { y += 70; text(pics.length > 1 ? 'Reference photos' : 'Reference photo', 80, y, 26, '#756a6e'); drawPhotos(g, pics, y); }
  if (upi) { y += pics.length ? photoRows(pics) * 440 + 40 : 40; drawUpiQr(g, upi, y + 20, text, rs); }
  text(`Thank you for choosing ${shop}`, W / 2, H - 90, 30, '#1f6844', 'center', 600);

  return canvasToPdf(c, W, H, `${billNo(inv.no)}.pdf`);
}

// Wrap a drawn page (a canvas) in a one-page PDF file.
function canvasToPdf(c, W, H, name) {
  const jpg = Uint8Array.from(atob(c.toDataURL('image/jpeg', .92).split(',')[1]), x => x.charCodeAt(0));
  const pw = 595, ph = Math.round(595 * H / W), enc = new TextEncoder(), parts = [], offsets = [];
  let at = 0;
  const push = b => { const u = typeof b === 'string' ? enc.encode(b) : b; parts.push(u); at += u.length; };
  const obj = (n, ...body) => { offsets[n] = at; push(`${n} 0 obj\n`); body.forEach(push); push('\nendobj\n'); };
  const draw = `q ${pw} 0 0 ${ph} 0 0 cm /I Do Q`;
  push('%PDF-1.4\n');
  obj(1, '<</Type/Catalog/Pages 2 0 R>>');
  obj(2, '<</Type/Pages/Kids[3 0 R]/Count 1>>');
  obj(3, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${pw} ${ph}]/Resources<</XObject<</I 4 0 R>>>>/Contents 5 0 R>>`);
  obj(4, `<</Type/XObject/Subtype/Image/Width ${W}/Height ${H}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${jpg.length}>>\nstream\n`, jpg, '\nendstream');
  obj(5, `<</Length ${draw.length}>>\nstream\n${draw}\nendstream`);
  const xref = at;
  push(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map(n => String(offsets[n]).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
  return new File(parts, name, { type: 'application/pdf' });
}

// The booking receipt: what was ordered, what was received in advance, what is still to pay, the note and the photo.
async function receiptPdf(b, photos, shop) {
  const pics = await loadPhotos(photos);
  const upi = await remainingQr(Math.max(0, b.lines.reduce((s, l) => s + l.qty * l.price, 0) - (Number(b.advance_cash) + Number(b.advance_upi))), 'Booking ' + b.client_name);
  const adv = Number(b.advance_cash) + Number(b.advance_upi), total = b.lines.reduce((s, l) => s + l.qty * l.price, 0);
  const W = 1240, H = Math.max(1754, 900 + b.lines.length * 62 + (b.note ? 40 * Math.ceil(String(b.note).length / 45) + 90 : 0) + (pics.length ? photoRows(pics) * 440 + 110 : 0) + (upi ? 380 : 0));
  const c = h('canvas', { width: W, height: H }), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  const logo = new Image(); logo.src = '/logo.svg';
  try { await logo.decode(); g.drawImage(logo, 80, 70, 350, 183); } catch {}
  const text = (s, x, y, size = 30, color = '#2a2225', align = 'left', weight = 400, max) => {
    g.font = `${weight} ${size}px Poppins, 'Noto Sans Devanagari', sans-serif`; g.fillStyle = color; g.textAlign = align; g.fillText(s, x, y, max);
  };
  const rule = (y, color = '#e9e3de') => { g.fillStyle = color; g.fillRect(80, y, W - 160, 2); };
  const rs = n => '₹' + Number(n).toLocaleString('en-IN');
  const dm = d => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  text('RECEIPT', W - 80, 120, 52, '#b8124c', 'right', 600);
  text('Booking', W - 80, 170, 32, '#2a2225', 'right', 600);
  text(dm(b.created_at || new Date()), W - 80, 215, 28, '#756a6e', 'right');
  text('Received from', 80, 340, 26, '#756a6e');
  text(b.client_name, 80, 385, 36, '#2a2225', 'left', 600, 800);
  if (b.client_phone) text(b.client_phone, 80, 428, 30, '#756a6e');
  let y = 510;
  text('Item', 80, y, 26, '#756a6e'); text('Qty', 780, y, 26, '#756a6e', 'right'); text('Price', 960, y, 26, '#756a6e', 'right'); text('Amount', W - 80, y, 26, '#756a6e', 'right');
  rule(y + 20, '#2a2225');
  for (const l of b.lines) {
    y += 62;
    text(l.name, 80, y, 30, '#2a2225', 'left', 400, 620); text(String(l.qty), 780, y, 30, '#2a2225', 'right'); text(rs(l.price), 960, y, 30, '#2a2225', 'right'); text(rs(l.qty * l.price), W - 80, y, 30, '#2a2225', 'right');
    rule(y + 20);
  }
  const extra = (label, value, color = '#2a2225') => { y += 60; text(label, 960, y, 30, '#756a6e', 'right'); text(value, W - 80, y, 30, color, 'right', 600); };
  y += 30; extra('Order total (estimate)', rs(total));
  y += 20; text('Advance received', 960, y + 60, 38, '#2a2225', 'right', 600); text(adv > 0 ? rs(adv) : 'None', W - 80, y + 60, 46, '#b8124c', 'right', 600); y += 60;
  if (adv > 0) extra(`Taken on ${dm(b.advance_at || b.created_at)} (${b.advance_cash > 0 && b.advance_upi > 0 ? 'Cash + UPI' : b.advance_upi > 0 ? 'UPI' : 'Cash'})`, '');
  extra('Pending amount', rs(Math.max(0, total - adv)));
  extra('Ready by', dm(b.deadline));
  if (b.note) {
    y += 80; text('Note', 80, y, 26, '#756a6e');
    let line = '';
    for (const word of String(b.note).split(/\s+/)) {
      g.font = "400 28px Poppins, 'Noto Sans Devanagari', sans-serif";
      if (line && g.measureText(line + ' ' + word).width > W - 160) { y += 40; text(line, 80, y, 28); line = word; } else line = line ? line + ' ' + word : word;
    }
    y += 40; text(line, 80, y, 28);
  }
  if (pics.length) { y += 70; text(pics.length > 1 ? 'Reference photos' : 'Reference photo', 80, y, 26, '#756a6e'); drawPhotos(g, pics, y); }
  if (upi) { y += pics.length ? photoRows(pics) * 440 + 40 : 40; drawUpiQr(g, upi, y + 20, text, rs); }
  text(`Thank you for choosing ${shop}`, W / 2, H - 90, 30, '#1f6844', 'center', 600);
  return canvasToPdf(c, W, H, 'booking-receipt.pdf');
}
