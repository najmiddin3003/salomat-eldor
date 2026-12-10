'use strict';
// Kutubxonasiz oddiy PDF yaratuvchi: kunlik bemorlar ro'yxati (A4, albom holatida).
// Standart Helvetica shrifti ishlatiladi; kirill harflari lotinchaga o'giriladi.

const W = 842, H = 595, M = 36;   // A4 albom (pt) va chetlar

// Helvetica harf kengliklari (1/1000 em), belgilar 32..126
const HW = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722,
  667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556,
  333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];

const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'x', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: "'", ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya',
  ў: "o'", қ: 'q', ғ: "g'", ҳ: 'h' };
const WIN = { 'ʻ': 0x27, 'ʼ': 0x27, '‘': 0x27, '’': 0x27, '`': 0x27, '–': 0x96, '—': 0x97, '“': 0x22, '”': 0x22, '…': 0x85, '№': 'No' };

// Matnni PDF uchun WinAnsi baytlariga o'girish
function bytes(str) {
  const out = [];
  for (const ch of String(str == null ? '' : str)) {
    const lo = ch.toLowerCase();
    if (CYR[lo] != null) {
      const t = CYR[lo];
      (ch !== lo && t ? t[0].toUpperCase() + t.slice(1) : t).split('').forEach(c => out.push(c.charCodeAt(0)));
      continue;
    }
    if (WIN[ch] != null) { typeof WIN[ch] === 'string' ? WIN[ch].split('').forEach(c => out.push(c.charCodeAt(0))) : out.push(WIN[ch]); continue; }
    const c = ch.codePointAt(0);
    out.push(c >= 32 && c < 127 ? c : c >= 160 && c <= 255 ? c : 63);
  }
  return out;
}
const width = (str, size, bold) => bytes(str).reduce((a, c) => a + (c >= 32 && c <= 126 ? HW[c - 32] : 556), 0) * size / 1000 * (bold ? 1.08 : 1);
function fit(str, max, size, bold) {
  str = String(str == null ? '' : str);
  if (width(str, size, bold) <= max) return str;
  while (str.length > 1 && width(str + '...', size, bold) > max) str = str.slice(0, -1);
  return str + '...';
}
const hex = s => '<' + bytes(s).map(b => b.toString(16).padStart(2, '0')).join('') + '>';

class Doc {
  constructor(w, h) { this.w = w || W; this.h = h || H; this.pages = []; this.newPage(); }
  newPage() { this.ops = []; this.pages.push(this.ops); this.y = this.h - M; }
  // Matnni markazga qo'yish
  center(y, s, size = 9, bold = false, color) { this.text((this.w - width(s, size, bold)) / 2, y, s, size, bold, color); }
  // QR-kod (m - modullar matritsasi), x, y - pastki chap burchak, s - o'lcham
  qr(x, y, s, m) {
    const n = m.length, k = s / n, ops = ['0 g'];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (m[r][c]) ops.push(`${(x + c * k).toFixed(2)} ${(y + (n - 1 - r) * k).toFixed(2)} ${(k + 0.02).toFixed(2)} ${(k + 0.02).toFixed(2)} re`);
    this.ops.push(ops.join(' ') + ' f');
  }
  text(x, y, s, size = 9, bold = false, color) {
    this.ops.push(`BT ${color || '0.06 0.19 0.18'} rg /F${bold ? 2 : 1} ${size} Tf ${x.toFixed(1)} ${y.toFixed(1)} Td ${hex(s)} Tj ET`);
  }
  rect(x, y, w, h, gray) { this.ops.push(`${gray} g ${x} ${y.toFixed(1)} ${w} ${h} re f 0 g`); }
  line(x1, y1, x2, y2) { this.ops.push(`0.8 G 0.5 w ${x1} ${y1.toFixed(1)} m ${x2} ${y2.toFixed(1)} l S`); }
  // Brend logotipi: yashil kvadrat, oq xoch, markazida yashil nuqta (x, y - pastki chap burchak, s - o'lcham)
  logo(x, y, s) {
    const k = s / 64, X = v => (x + v * k).toFixed(2), Y = v => (y + (64 - v) * k).toFixed(2), C = 0.5523;
    const rr = (x0, y0, w, h, r) => {
      const a = r * C;
      return `${X(x0 + r)} ${Y(y0)} m ${X(x0 + w - r)} ${Y(y0)} l ${X(x0 + w - r + a)} ${Y(y0)} ${X(x0 + w)} ${Y(y0 + r - a)} ${X(x0 + w)} ${Y(y0 + r)} c ` +
        `${X(x0 + w)} ${Y(y0 + h - r)} l ${X(x0 + w)} ${Y(y0 + h - r + a)} ${X(x0 + w - r + a)} ${Y(y0 + h)} ${X(x0 + w - r)} ${Y(y0 + h)} c ` +
        `${X(x0 + r)} ${Y(y0 + h)} l ${X(x0 + r - a)} ${Y(y0 + h)} ${X(x0)} ${Y(y0 + h - r + a)} ${X(x0)} ${Y(y0 + h - r)} c ` +
        `${X(x0)} ${Y(y0 + r)} l ${X(x0)} ${Y(y0 + r - a)} ${X(x0 + r - a)} ${Y(y0)} ${X(x0 + r)} ${Y(y0)} c h`;
    };
    const circle = (cx, cy, r) => rr(cx - r, cy - r, 2 * r, 2 * r, r);
    this.ops.push(`0.055 0.478 0.42 rg ${rr(0, 0, 64, 64, 16)} f`);
    this.ops.push(`1 1 1 rg ${rr(24, 11, 16, 42, 3)} f ${rr(11, 24, 42, 16, 3)} f`);
    this.ops.push(`0.055 0.478 0.42 rg ${circle(32, 32, 7)} f 0.5 0.88 0.79 rg ${circle(32, 32, 3.2)} f 0 g`);
  }
  build() {
    const objs = [], add = s => objs.push(s) && objs.length;
    add('<< /Type /Catalog /Pages 2 0 R >>');
    add('');   // Pages keyinroq to'ldiriladi
    add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids = this.pages.map(ops => {
      const stream = ops.join('\n');
      const c = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
      return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${this.w} ${this.h}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${c} 0 R >>`);
    });
    objs[1] = `<< /Type /Pages /Kids [${kids.map(k => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
    let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
    const offs = objs.map((o, i) => { const at = Buffer.byteLength(out, 'latin1'); out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}

const STATUS = { waiting: 'Kutmoqda', called: 'Chaqirildi', done: 'Qabul qilindi', skipped: "O'tkazib yuborildi", cancelled: 'Bekor qilindi' };
const PRIORITY = ['Oddiy', 'Imtiyozli', 'Shoshilinch'];
const pad = n => String(n).padStart(2, '0');
const dmy = day => day.split('-').reverse().join('.');
// O'zbekiston vaqti (UTC+5): kompyuter soati boshqa mintaqada bo'lsa ham
const uzDate = ts => new Date(+ts + 5 * 3600000);
const hm = ts => { if (!ts) return ''; const d = uzDate(ts); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); };
const money = n => n ? String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + " so'm" : '';

// Kunlik hisobot: day = 'YYYY-MM-DD'
function dailyReport({ day, tickets, doctors, hospital = 'Markaziy shifoxona', now = Date.now() }) {
  const doc = new Doc(), byId = {};
  (doctors || []).forEach(d => { byId[d.id] = d; });
  const docName = id => (byId[id] || {}).name || "O'chirilgan shifokor";
  const list = (tickets || []).slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const n = uzDate(now);
  const sent = `${pad(n.getUTCDate())}.${pad(n.getUTCMonth() + 1)}.${n.getUTCFullYear()}, soat ${hm(now)} (Toshkent vaqti)`;
  const footer = () => doc.pages.forEach((ops, i) => {
    ops.push(`BT 0.45 0.5 0.5 rg /F1 8 Tf ${M} 20 Td ${hex(hospital + ' - elektron navbat tizimi. Hisobot: ' + dmy(day))} Tj ET`);
    ops.push(`BT 0.45 0.5 0.5 rg /F1 8 Tf ${W - M - 70} 20 Td ${hex('Sahifa ' + (i + 1) + ' / ' + doc.pages.length)} Tj ET`);
  });

  doc.logo(M, doc.y - 46, 46);
  const T = M + 58;
  doc.text(T, doc.y - 14, hospital + ": bemorlar ro'yxati", 16, true);
  doc.text(T, doc.y - 32, 'Sana: ' + dmy(day) + ' (' + day.slice(0, 4) + '-yil)', 11);
  doc.text(T, doc.y - 47, 'Hisobot tuzilgan vaqt: ' + sent + '.   Jami bemorlar: ' + list.length, 10, false, '0.27 0.4 0.39');
  doc.text(W - M - 150, doc.y - 14, "Sog'ligingiz - markazda", 10, true, '0.055 0.478 0.42');
  doc.y -= 68;

  const PAY = { naqd: 'naqd', karta: 'karta', click: 'Click', payme: 'Payme' };
  const payCell = t => t.pay ? money(t.pay.sum).replace(" so'm", '') + ' ' + (PAY[t.pay.method] || '') : '-';
  const cols = [['No', 25], ['Talon', 50], ['Bemor', 140], ['Telefon', 100], ['Shifokor', 120], ['Turi', 65], ['Keldi', 45], ['Chaqirildi', 55], ['Holat', 80], ["To'lov", 90]];
  const head = () => {
    doc.rect(M, doc.y - 18, W - 2 * M, 18, 0.9);
    let x = M;
    cols.forEach(([t, w]) => { doc.text(x + 4, doc.y - 12.5, t, 9, true); x += w; });
    doc.y -= 18;
  };
  head();
  if (!list.length) { doc.text(M + 4, doc.y - 14, "Bu kunda bemor ro'yxatga olinmagan.", 10); doc.y -= 20; }
  list.forEach((t, i) => {
    if (doc.y - 16 < M + 20) { doc.newPage(); head(); }
    const vals = [i + 1, t.number, t.name, t.phone, docName(t.doctorId), PRIORITY[t.priority] || '', hm(t.createdAt), hm(t.calledAt), STATUS[t.status] || t.status, payCell(t)];
    let x = M;
    vals.forEach((v, j) => { doc.text(x + 4, doc.y - 11.5, fit(v, cols[j][1] - 8, 9), 9); x += cols[j][1]; });
    doc.line(M, doc.y - 16, W - M, doc.y - 16);
    doc.y -= 16;
  });

  // Shifokorlar bo'yicha yig'indi
  const ids = [...new Set((doctors || []).map(d => d.id).concat(list.map(t => t.doctorId)))];
  const need = 50 + ids.length * 16;
  if (doc.y - need < M + 20) doc.newPage(); else doc.y -= 24;
  doc.text(M, doc.y - 12, "Shifokorlar bo'yicha", 12, true);
  doc.y -= 22;
  const sc = [['Shifokor', 200], ['Mutaxassislik', 120], ['Jami', 50], ['Qabul qilindi', 85], ["Bekor / o'tkazildi", 105], ['Qabul narxi', 100], ["To'langan", 110]];
  doc.rect(M, doc.y - 18, sc.reduce((a, c) => a + c[1], 0), 18, 0.9);
  let x = M;
  sc.forEach(([t, w]) => { doc.text(x + 4, doc.y - 12.5, t, 9, true); x += w; });
  doc.y -= 18;
  ids.forEach(id => {
    const ts = list.filter(t => t.doctorId === id), d = byId[id] || {};
    if (!ts.length && !byId[id]) return;
    const vals = [docName(id), d.dept || '', ts.length, ts.filter(t => t.status === 'done').length,
      ts.filter(t => t.status === 'cancelled' || t.status === 'skipped').length, money(d.price), money(ts.reduce((a, t) => a + (t.pay ? +t.pay.sum || 0 : 0), 0)) || '-'];
    x = M;
    vals.forEach((v, j) => { doc.text(x + 4, doc.y - 11.5, fit(v, sc[j][1] - 8, 9), 9); x += sc[j][1]; });
    doc.line(M, doc.y - 16, M + sc.reduce((a, c) => a + c[1], 0), doc.y - 16);
    doc.y -= 16;
  });
  // Kassa yakuni
  const paid = list.filter(t => t.pay && +t.pay.sum > 0), byM = {};
  paid.forEach(t => { byM[t.pay.method] = (byM[t.pay.method] || 0) + +t.pay.sum; });
  if (doc.y - 40 < M + 20) doc.newPage(); else doc.y -= 14;
  doc.text(M, doc.y - 12, 'Kassa: jami ' + (money(paid.reduce((a, t) => a + +t.pay.sum, 0)) || "0 so'm") + ' (' + paid.length + " ta to'lov)" +
    (paid.length ? ':  ' + Object.keys(byM).map(k => (PAY[k] || k) + ' ' + money(byM[k])).join(',  ') : ''), 11, true);
  doc.y -= 20;
  footer();
  return doc.build();
}

// Navbat cheki (80 mm lik chek o'lchamida): Telegram orqali yoki registraturada olingan talon
const PAYN = { naqd: 'Naqd', karta: 'Karta', click: 'Click', payme: 'Payme' };
function ticketReceipt({ ticket: t, doctor: d = {}, hospital = {}, ahead, minutes, qr, now = Date.now() }) {
  const w = 230, doc = new Doc(w, 560), L = 16, R = w - 16, green = '0.055 0.478 0.42', gray = '0.35 0.42 0.41';
  let y = 560 - 20;
  doc.logo((w - 34) / 2, y - 34, 34); y -= 48;
  doc.center(y, hospital.name || 'Markaziy shifoxona', 12, true); y -= 13;
  doc.center(y, "Sog'ligingiz - markazda", 8, true, green); y -= 22;
  doc.center(y, 'NAVBAT CHEKI', 10, true, gray); y -= 40;
  doc.center(y, t.number, 40, true, green); y -= 18;
  const st = { waiting: 'Kutmoqda', called: 'Chaqirildi', done: 'Qabul qilindi', skipped: "O'tkazib yuborildi", cancelled: 'Bekor qilingan' }[t.status] || '';
  doc.center(y, st + (t.status === 'waiting' && ahead != null ? (ahead ? `: oldingizda ${ahead} kishi (~${minutes} daq)` : ': keyingi navbat sizniki') : ''), 8.5, false, gray); y -= 12;
  const dash = () => { for (let x = L; x < R; x += 6) doc.ops.push(`0.7 G 0.6 w ${x} ${y.toFixed(1)} m ${x + 3} ${y.toFixed(1)} l S`); y -= 14; };
  dash();
  const ph = String(t.phone || '').replace(/(\+998 \d\d )\d{3} \d{2}/, '$1*** **');   // telefon qisman yashiriladi
  const d0 = uzDate(t.createdAt || now);
  const rows = [['Bemor', t.name], ['Telefon', ph], ['Shifokor', d.name || ''], ['Mutaxassislik', d.dept || ''], ['Xona', d.room || ''],
    ['Sana', `${pad(d0.getUTCDate())}.${pad(d0.getUTCMonth() + 1)}.${d0.getUTCFullYear()}, ${hm(t.createdAt || now)}`],
    ['Qanday olingan', t.src === 'telegram' ? 'Telegram bot orqali' : 'Registraturada'], ['Qabul narxi', money(d.price) || 'kiritilmagan']];
  rows.forEach(([k, v]) => {
    doc.text(L, y, k + ':', 8.5, false, gray);
    const vv = fit(v, R - L - 78, 8.5, true); doc.text(R - width(vv, 8.5, true), y, vv, 8.5, true); y -= 13;
  });
  y -= 2; dash(); y -= 4;
  if (t.pay) {
    doc.rect(L, y - 18, R - L, 32, 0.9);
    doc.center(y, "TO'LANDI", 11, true, '0.04 0.48 0.24');
    doc.center(y - 12, `${money(t.pay.sum) || "0 so'm"} (${PAYN[t.pay.method] || ''}), ${hm(t.pay.at)}`, 8.5, false);
  } else {
    doc.center(y, "TO'LANMAGAN", 11, true, '0.7 0.29 0.16');
    doc.center(y - 12, 'Registraturada talon raqamini aytib to\'lang', 8, false, gray);
  }
  y -= 34;
  if (qr && qr.matrix) {
    const s = 92; doc.qr((w - s) / 2, y - s, s, qr.matrix); y -= s + 12;
    doc.center(y, "Navbatni kuzatish: shifoxona Wi-Fi'ida skanerlang", 7.5, false, gray); y -= 14;
  }
  dash();
  doc.center(y, "Kelganingizda registraturaga talon raqamini ayting.", 7.5, false); y -= 10;
  if (hospital.address) { doc.center(y, fit(hospital.address, R - L, 7.5), 7.5, false, gray); y -= 10; }
  if (hospital.phone) { doc.center(y, 'Tel: ' + hospital.phone, 7.5, false, gray); y -= 10; }
  doc.center(y, 'Chek: ' + String(t.id).slice(-8).toUpperCase() + '   Chiqarildi: ' + hm(now), 7, false, gray);
  return doc.build();
}

module.exports = { dailyReport, ticketReceipt };