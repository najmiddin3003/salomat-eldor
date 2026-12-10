'use strict';
// Kutubxonasiz Node.js serveri. Ishga tushirish: node server.js  (http://localhost:3000)
//
// Chaqiruv ovozi (faqat o'zbek tilida):
//  1) Admin bo'limida yozib olingan ovozlar "ovozlar" papkasida saqlanadi va internetsiz ishlaydi.
//  2) Ixtiyoriy: Microsoft Azure'ning o'zbekcha "Madina" ovozi. Buning uchun kalit bilan ishga tushiring:
//       Windows:  set AZURE_TTS_KEY=kalit&& set AZURE_TTS_REGION=westeurope&& node server.js
//       Linux:    AZURE_TTS_KEY=kalit AZURE_TTS_REGION=westeurope node server.js
//     Bir marta aytilgan ibora tts-cache papkasiga saqlanadi va keyin internetsiz ishlaydi.
//
// Xabarnomalar (Admin -> "Xabarnoma va hisobot" bo'limida sozlanadi):
//  - parol yoki email o'zgarsa: admin Telegramiga xabar;
//  - har kuni soat 00:00 dan keyin kechagi bemorlar ro'yxati PDF qilib admin emailiga (Gmail orqali) yuboriladi.
//    Server o'sha paytda o'chiq bo'lsa, yoqilganda yuboradi.
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { dailyReport, ticketReceipt } = require('./pdf');
const { qrMatrix } = require('./qr');
const xabar = require('./xabarlar');
const baza = require('./baza');   // MongoDB (.env faylida MONGODB_URI va MONGODB_DB)
// Barcha sozlamalar muhit o'zgaruvchilaridan yoki .env faylidan olinadi (.env.example ga qarang)
const PORT = +process.env.PORT || 3000, HOST = process.env.HOST || '0.0.0.0';
const PROD = process.env.NODE_ENV === 'production';
const PUBLIC_URL = String(process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');   // masalan: https://navbat.salomat.uz (talondagi QR-kod uchun)
const TRUST_PROXY = /^(1|true|ha)$/i.test(process.env.TRUST_PROXY || '');           // nginx / Cloudflare ortida bo'lsa: haqiqiy IP X-Forwarded-For dan olinadi
// Eski versiyadan bir marta ko'chirish uchun o'qiladi (yozilmaydi): data.json, arxiv/, ovozlar/
const DB = path.join(__dirname, 'data.json'), CLIP_DIR = path.join(__dirname, 'ovozlar');
const AZURE_KEY = process.env.AZURE_TTS_KEY || '', AZURE_REGION = process.env.AZURE_TTS_REGION || 'westeurope';
const AZURE_VOICE = process.env.AZURE_TTS_VOICE || 'uz-UZ-MadinaNeural';   // erkak ovozi: uz-UZ-SardorNeural
const sha = s => crypto.createHash('sha256').update('shifoxona:' + s).digest('hex');
const tokenKey = t => crypto.createHash('sha256').update(String(t)).digest('hex');
// Parollar qaytarib bo'lmaydigan shaklda (scrypt, har biriga alohida tuz) saqlanadi: faylni o'g'irlagan odam ham parolni bilmaydi
// Oxirgi kiritilgan parol Telegram xabari uchun qulflangan (AES-256) holda saqlanadi.
// Kalit bazada emas, MAXFIY_KALIT muhit o'zgaruvchisida turadi: baza o'g'irlansa ham undagi parollarni o'qib bo'lmaydi.
// (Eski versiyadagi maxfiy.key fayli bo'lsa, vaqtincha o'shandan o'qiladi.)
const SECRET = (() => {
  const ok = h => { const b = Buffer.from(String(h || '').trim(), 'hex'); return b.length === 32 ? b : null; };
  const env = ok(process.env.MAXFIY_KALIT);
  if (env) return env;
  const KEY_FILE = path.join(__dirname, 'maxfiy.key');
  const file = !PROD && fs.existsSync(KEY_FILE) && ok(fs.readFileSync(KEY_FILE, 'utf8'));
  if (file) { console.warn("Diqqat: kalit maxfiy.key faylidan olindi. Uni .env dagi MAXFIY_KALIT ga ko'chiring: MAXFIY_KALIT=" + file.toString('hex')); return file; }
  console.error("MAXFIY_KALIT berilmagan (64 ta hex belgi). .env fayliga shu qatorni qo'shing va qayta ishga tushiring:\nMAXFIY_KALIT=" + crypto.randomBytes(32).toString('hex'));
  process.exit(1);
})();
const seal = t => {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', SECRET, iv);
  const e = Buffer.concat([c.update(String(t), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), e].map(b => b.toString('base64')).join('.');
};
const unseal = s => {
  try {
    const [iv, tag, e] = String(s).split('.').map(x => Buffer.from(x, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', SECRET, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(e), d.final()]).toString('utf8');
  } catch (err) { return ''; }
};
const hashPass = p => { const salt = crypto.randomBytes(16).toString('hex'); return 'scrypt$' + salt + '$' + crypto.scryptSync(String(p), salt, 32).toString('hex'); };
// Hamma biladigan yoki juda oddiy parollar: bunday parol bilan kirilsa, darhol yangisini qo'yish talab qilinadi
const WEAK = new Set(['admin123', 'reg123', 'doc123', '123456', '1234567', '12345678', '123456789', '111111', '000000', 'qwerty', 'parol123', 'password', 'admin1', 'shifokor']);
const weakPass = (p, login) => WEAK.has(String(p).toLowerCase()) || String(p).toLowerCase() === String(login || '').toLowerCase() || /^(.)\1+$/.test(String(p));
function checkPass(u, p) {
  p = String(p == null ? '' : p);
  if (String(u.pass).startsWith('scrypt$')) {
    const [, salt, h] = u.pass.split('$');
    return crypto.timingSafeEqual(crypto.scryptSync(p, salt, 32), Buffer.from(h, 'hex'));
  }
  return u.pass === sha(p);   // eski usul (birinchi kirishda yangisiga o'tkaziladi)
}
const DEFAULT_USERS = [
  { login: 'admin', pass: sha('admin123'), role: 'admin', email: '', phone: '' },
  { login: 'registrator', pass: sha('reg123'), role: 'registrator', email: '', phone: '' },
  { login: 'shifokor', pass: sha('doc123'), role: 'doctor', email: '', phone: '' }
];
// Hisobotdagi shifokor nomlari uchun (admin ro'yxatni hali o'zgartirmagan bo'lsa)
const DEFAULT_DOCTORS = [
  { id: 'd1', name: 'Dr. Karimov A.', dept: 'Terapevt', room: '101-xona', prefix: 'T' },
  { id: 'd2', name: 'Dr. Yusupova N.', dept: 'Pediatr', room: '102-xona', prefix: 'P' },
  { id: 'd3', name: 'Dr. Rahimov B.', dept: 'Kardiolog', room: '205-xona', prefix: 'K' },
  { id: 'd4', name: 'Dr. Tursunova D.', dept: 'Nevrolog', room: '208-xona', prefix: 'N' },
  { id: 'd5', name: 'Dr. Ergashev S.', dept: 'Lor', room: '110-xona', prefix: 'L' }
];
const ROLE_NAMES = { admin: 'Admin', registrator: 'Registrator', doctor: 'Shifokor' };
// Ma'lumotlar MongoDB da saqlanadi. Server ishlayotganda ular xotirada (db) turadi,
// saveDb() esa o'zgargan qismlarni MongoDB ga yozadi (start() ichida yuklanadi).
let db = null, store = null, bot = null;
const H = () => db.hospital.name || 'Markaziy shifoxona';
const saveDb = () => { store.save(db); };
// Muhim o'zgarishlar: javob faqat MongoDB ga yozib bo'lingandan keyin qaytariladi.
// Baza 10 soniyada javob bermasa, foydalanuvchiga xato ko'rsatiladi (o'zgarish xotirada qoladi va baza tiklanganda yoziladi).
const persist = () => Promise.race([store.save(db), new Promise((ok, no) => setTimeout(() => no(Object.assign(new Error("Ma'lumotlar bazasi javob bermayapti. Birozdan keyin qayta urinib ko'ring."), { status: 503 })), 10000))]);
// Ulanish va yuklash. MongoDB bo'sh bo'lsa va eski data.json bor bo'lsa, u avtomatik ko'chiriladi.
async function loadDb() {
  store = await baza.connect();
  if (await store.isEmpty() && fs.existsSync(DB) && fs.statSync(DB).size > 0) {
    try {
      const r = await store.importData(JSON.parse(fs.readFileSync(DB, 'utf8')), baza.readArchives(ARCHIVE_DIR));
      console.log(`[mongodb] data.json ko'chirildi: ${r.users} foydalanuvchi, ${r.patients} bemor, ${r.days} kunlik arxiv, ${r.audit} jurnal yozuvi`);
    } catch (e) { console.error("[mongodb] data.json ko'chirilmadi: " + e.message); }
  }
  db = Object.assign({ users: [], state: null, version: 0 }, await store.load(localDay(-62)));
  if (!Array.isArray(db.users) || !db.users.length) {
    // Yangi (bo'sh) baza: birinchi admin .env dagi ADMIN_LOGIN / ADMIN_PAROL dan yaratiladi.
    // Ular berilmasa (faqat sinov uchun) standart foydalanuvchilar qo'shiladi; birinchi kirishda parolni almashtirish majburiy.
    const al = str(process.env.ADMIN_LOGIN || 'admin', 30), ap = String(process.env.ADMIN_PAROL || '');
    if (ap) {
      if (ap.length < 8 || weakPass(ap, al)) throw Object.assign(new Error("ADMIN_PAROL juda oddiy: kamida 8 belgili murakkab parol bering"), { fatal: true });
      db.users = [{ login: al, pass: hashPass(ap), lastPass: seal(ap), role: 'admin', email: '', phone: '', changedAt: stamp() }];
      console.log(`[mongodb] birinchi admin yaratildi: ${al}`);
    } else if (PROD) throw Object.assign(new Error("Baza bo'sh. Birinchi admin uchun .env ga ADMIN_LOGIN va ADMIN_PAROL yozing"), { fatal: true });
    else db.users = DEFAULT_USERS.map(u => Object.assign({}, u));
  }
  db.version = Number(db.version) || 0;
  if (!Array.isArray(db.patients)) db.patients = [];
  // Shifoxona haqida umumiy ma'lumot (hamma ko'radi, faqat admin o'zgartiradi)
  db.hospital = Object.assign({ name: 'Markaziy shifoxona', address: '', phone: '', floors: '', rooms: '', doctors: '', hours: '', about: '' }, db.hospital);
  if (!db.history || typeof db.history !== 'object') db.history = {};   // kunlar bo'yicha arxiv (hisobot uchun)
  db.settings = Object.assign({ mail: {}, telegram: {}, yandex: {} }, db.settings);
  ['mail', 'telegram', 'yandex'].forEach(k => { if (!db.settings[k] || typeof db.settings[k] !== 'object') db.settings[k] = {}; });
  delete db.settings.eskiz;   // SMS (Eskiz) olib tashlangan
  db.users.forEach(u => { if (u.email == null) u.email = ''; if (u.phone == null) u.phone = ''; });
  if (!Array.isArray(db.tgDelete)) db.tgDelete = [];
  saveDb();
}
const clients = new Set();
// Yozib olingan ovozlar MongoDB "clips" kolleksiyasida. Ro'yxati: { kalit: o'zgartirilgan vaqti } (brauzer keshini yangilash uchun)
let clipIndex = {};
const clipList = () => Object.assign({}, clipIndex);
// Eski "ovozlar" papkasidagi wav fayllar bir marta MongoDB ga ko'chiriladi
async function loadClips() {
  if (!(await store.clips.count()) && fs.existsSync(CLIP_DIR)) {
    let n = 0;
    for (const f of fs.readdirSync(CLIP_DIR)) {
      const m = f.match(/^([a-z0-9-]{1,60})\.wav$/);
      if (m) { await store.clips.put(m[1], fs.readFileSync(path.join(CLIP_DIR, f))); n++; }
    }
    if (n) console.log(`[mongodb] ${n} ta chaqiruv ovozi "ovozlar" papkasidan ko'chirildi`);
  }
  clipIndex = await store.clips.index();
}
const FILES = { 'index.html': 'text/html; charset=utf-8', 'style.css': 'text/css; charset=utf-8', 'script.js': 'text/javascript; charset=utf-8', 'qr.js': 'text/javascript; charset=utf-8' };
// Saytning ochiq manzili (PUBLIC_URL). Berilmagan bo'lsa: shu kompyuterning mahalliy tarmoqdagi manzili (Wi-Fi yoki kabel)
function lanUrl() {
  if (PUBLIC_URL) return PUBLIC_URL;
  const nets = require('os').networkInterfaces(), list = [];
  Object.keys(nets).forEach(n => (nets[n] || []).forEach(a => { if ((a.family === 'IPv4' || a.family === 4) && !a.internal) list.push({ n, ip: a.address }); }));
  const pick = list.find(x => /^192\.168\./.test(x.ip)) || list.find(x => /^10\./.test(x.ip)) || list.find(x => /^172\.(1[6-9]|2\d|3[01])\./.test(x.ip)) || list[0];
  return pick ? `http://${pick.ip}:${PORT}` : '';
}

const send = (res, code, obj) => { if (res.headersSent) return; res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const readBody = req => new Promise(ok => {
  let b = '';
  req.on('data', c => { b += c; if (b.length > 5e6) req.destroy(); });
  req.on('end', () => { try { ok(JSON.parse(b)); } catch (e) { ok({}); } });
  req.on('error', () => ok({}));
});
const clientIp = req => (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '';
const tokenOf = req => (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
// Sessiyalar MongoDB da: har so'rovda bazadan tekshiriladi (server qayta ishga tushsa ham hech kim chiqib ketmaydi,
// bazada sessiya o'chirilsa, darhol kuchga kiradi). 30 kundan keyin MongoDB o'zi o'chiradi.
const sessionOf = req => { const t = tokenOf(req); return t ? store.sessions.get(tokenKey(t)) : Promise.resolve(null); };
const who = async req => {
  const s = await sessionOf(req);
  const u = s && !s.mustChange && db.users.find(x => x.login === s.login);
  return u ? { login: u.login, role: u.role, doctorId: u.role === 'doctor' ? (u.doctorId || '') : '' } : null;
};
// Kirishsiz so'rov (tablo) uchun: telefon va to'liq ism berilmaydi, faqat tablo uchun keraklisi
const publicState = s => s && Object.assign({}, s, {
  public: true,
  tickets: (s.tickets || []).filter(t => t.status === 'waiting' || t.status === 'called').map(t => ({
    id: t.id, number: t.number, doctorId: t.doctorId, priority: t.priority, status: t.status,
    createdAt: t.createdAt, calledAt: t.calledAt, name: String(t.name || '').trim().split(/\s+/)[0]
  }))
});

const pad2 = n => String(n).padStart(2, '0');
// Hamma vaqt O'zbekiston vaqtida (UTC+5): server qaysi mintaqada bo'lsa ham hisobot Toshkent yarim tunida yuboriladi
const UZ_OFFSET = 5 * 3600000;
const uzDate = (ts = Date.now()) => new Date(+ts + UZ_OFFSET);   // faqat getUTC... bilan o'qiladi
const localDay = (shift = 0) => { const d = uzDate(Date.now() + shift * 864e5); return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()); };
const stamp = (ts = Date.now()) => { const d = uzDate(ts); return `${pad2(d.getUTCDate())}.${pad2(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`; };
const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const normPhone = p => { const d = String(p || '').replace(/\D/g, ''); return d.length === 9 ? '998' + d : d.length === 12 && d.startsWith('998') ? d : null; };
const fmtPhone = d => d ? `+${d.slice(0, 3)} ${d.slice(3, 5)} ${d.slice(5, 8)} ${d.slice(8, 10)} ${d.slice(10)}` : '';
const isEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const isAdmin = s => s && s.role === 'admin';
const broadcast = msg => clients.forEach(c => c.write('data: ' + msg + '\n\n'));

// Har bir navbat kunlik arxivga ham yoziladi ("Kunni tozalash" yoki yangi kun ularni hisobotdan o'chirmaydi)
function archive(state) {
  if (!state || !/^\d{4}-\d{2}-\d{2}$/.test(state.day || '')) return;
  const h = db.history[state.day] = db.history[state.day] || { tickets: [] };
  const byId = new Map(h.tickets.map(t => [t.id, t]));
  (state.tickets || []).forEach(t => byId.set(t.id, t));
  h.tickets = [...byId.values()];
  h.doctors = state.doctors && state.doctors.length ? state.doctors : (h.doctors || DEFAULT_DOCTORS);
  pruneHistory();
}
// 2 oydan eski kunlar xotiradan chiqariladi: ular MongoDB ning "history" kolleksiyasida qoladi
// (faqat bazaga yozib bo'lingan kunlar chiqariladi)
function pruneHistory() {
  const edge = localDay(-62);
  Object.keys(db.history).filter(k => k < edge && store.isSaved('history', k, db.history[k])).forEach(k => delete db.history[k]);
}
// Eski versiyadagi arxiv papkasi (faqat bir marta MongoDB ga ko'chirish uchun o'qiladi)
const ARCHIVE_DIR = path.join(__dirname, 'arxiv');
// Kunlar oralig'idagi arxiv (MongoDB + xotiradagi bugungi holat)
async function historyRange(from, to) {
  if (db.state) archive(db.state);
  return store.historyRange(from, to, db.history);
}

/* ---------- Xabarnomalar ---------- */
// Admin Telegramiga xabar; natija adminga ko'rsatiladi
async function notify(text) {
  const st = db.settings, out = [];
  if (st.telegram.token && st.telegram.chatId) {
    try { await xabar.sendTelegram(st.telegram, text); out.push('Telegram xabar yuborildi'); }
    catch (e) { out.push('Telegram: ' + e.message); }
  } else out.push('Telegram sozlanmagan');
  console.log('[xabarnoma] ' + text + ' -> ' + out.join('; '));
  return out;
}
const adminUser = () => db.users.find(u => u.role === 'admin') || {};

/* ---------- Parolli xabarlar: Telegram'da yashirin (bosganda ochiladi) va vaqt o'tib o'zi o'chadi ---------- */
// Rejimlar: hide10 / hide60 (yashirin, 10 daqiqa / 1 soatdan keyin o'chadi), hide (yashirin, o'chmaydi), off (parol yuborilmaydi)
const PASS_MODES = { hide10: 10, hide60: 60, hide: 0, off: 0 };
const passMode = () => PASS_MODES[db.settings.telegram.passMode] != null ? db.settings.telegram.passMode : 'hide10';
const escH = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Foydalanuvchi ma'lumotlari haqidagi xabar: Nomi, Parol, Email (parol rejimga qarab)
async function notifyCreds(head, u, pass) {
  const mode = passMode(), mins = PASS_MODES[mode], st = db.settings;
  const pw = mode === 'off' ? "<i>xavfsizlik uchun Telegram'ga yuborilmaydi</i>"
    : pass ? `<tg-spoiler>${escH(pass)}</tg-spoiler>` : "<i>noma'lum (foydalanuvchi bir marta tizimga kirgach ko'rinadi)</i>";
  const text = `<b>${escH(H())}</b>: ${escH(head)}\nNomi: <b>${escH(u.login)}</b>\nParol: ${pw}\nEmail: ${escH(u.email || 'kiritilmagan')}\nVaqt: ${escH(stamp())}` +
    (mode !== 'off' && pass ? `\n\n🔒 Parolni ko'rish uchun ustiga bosing.${mins ? ` Bu xabar ${mins === 60 ? '1 soat' : mins + ' daqiqa'}dan keyin o'zi o'chadi.` : ''}` : '');
  if (!(st.telegram.token && st.telegram.chatId)) return ['Telegram sozlanmagan'];
  try {
    const id = await xabar.sendTelegram(st.telegram, text, true);
    if (mins && id && pass && mode !== 'off') { db.tgDelete.push({ chatId: st.telegram.chatId, id, at: Date.now() + mins * 60000 }); saveDb(); }
    console.log('[xabarnoma] ' + head + ' (' + u.login + ') -> Telegram');
    return ['Telegram xabar yuborildi' + (mins && pass && mode !== 'off' ? ` (parol yashirin, ${mins === 60 ? '1 soat' : mins + ' daqiqa'}dan keyin o'chadi)` : '')];
  } catch (e) { return ['Telegram: ' + e.message]; }
}
async function tgCleanup() {
  const now = Date.now(), due = db.tgDelete.filter(x => x.at <= now);
  if (!due.length || !db.settings.telegram.token) return;
  for (const x of due) {
    try { await xabar.deleteTelegram(db.settings.telegram, x.chatId, x.id); } catch (e) { if (now - x.at < 3600000) continue; }   // 1 soat qayta urinadi
    db.tgDelete = db.tgDelete.filter(y => y !== x);
  }
  db.tgDelete = db.tgDelete.filter(x => now - x.at < 47 * 3600000);   // 48 soatdan keyin Telegram baribir o'chirtirmaydi
  saveDb();
}

/* ---------- Kunlik PDF hisobot ---------- */
async function reportPdf(day) {
  if (day === (db.state && db.state.day)) archive(db.state);
  const h = (await historyRange(day, day))[day] || { tickets: [], doctors: (db.state && db.state.doctors) || DEFAULT_DOCTORS };
  return dailyReport({ day, tickets: h.tickets, doctors: h.doctors && h.doctors.length ? h.doctors : DEFAULT_DOCTORS, hospital: H() });
}
// auto=true: 00:00 dagi avtomatik hisobot; aks holda admin tugmani bosgan (har bosishda alohida xat)
async function sendReport(day, auto) {
  const mail = db.settings.mail;
  const to = adminUser().email || mail.user;
  if (!mail.user || !mail.pass) throw new Error('Gmail sozlanmagan');
  const h = (await historyRange(day, day))[day] || { tickets: [] }, dmy = day.split('-').reverse().join('.');
  await xabar.sendMail(mail, {
    // Mavzuda yuborilgan vaqt bor: Gmail xatlarni bitta suhbatga yig'ib yubormaydi, har biri alohida ko'rinadi
    to, fromName: H(), subject: auto ? `Kunlik hisobot (avtomatik): ${dmy} kungi bemorlar` : `Bemorlar ro'yxati: ${dmy} (yuborildi ${stamp()}:${pad2(uzDate().getUTCSeconds())})`,
    text: `Assalomu alaykum!\n\n${auto ? 'Kunlik avtomatik hisobot (soat 00:00 dan keyin).\n' : ''}${dmy} (${day.slice(0, 4)}-yil) kuni ro'yxatga olingan bemorlar: ${h.tickets.length} ta.\n` +
      `To'liq ro'yxat ilova qilingan PDF faylda.\n\nHisobot yuborilgan vaqt: ${stamp()}\n${H()}, elektron navbat tizimi`,
    attachments: [{ filename: `bemorlar-${day}.pdf`, type: 'application/pdf', content: await reportPdf(day) }]
  });
  return to;
}
// Har 30 soniyada tekshiriladi: soat 00:00 o'tib, kechagi hisobot hali yuborilmagan bo'lsa, yuboriladi.
// Kompyuter bir necha kun o'chiq bo'lgan bo'lsa, yuborilmay qolgan kunlar ham (oxirgi 7 kun) ketma-ket yuboriladi.
let reportBusy = false, reportRetryAt = 0, reportFailSent = '';
function pendingDays() {
  const out = [];
  for (let i = 7; i >= 1; i--) {
    const d = localDay(-i);
    if (db.lastReport && d <= db.lastReport) continue;
    if (!db.lastReport && i > 1) continue;                    // birinchi marta: faqat kechagi kun
    out.push(d);
  }
  return out;
}
async function reportTick() {
  const mail = db.settings.mail;
  if (reportBusy || Date.now() < reportRetryAt || !mail.user || !mail.pass) return;
  const days = pendingDays();
  if (!days.length) return;
  reportBusy = true;
  try {
    for (const d of days) {
      const to = await sendReport(d, true);
      db.lastReport = d; db.lastReportError = ''; db.lastReportAt = stamp();
      audit(null, `Kunlik PDF hisobot avtomatik yuborildi: ${d} → ${to}`); saveDb();
      console.log(`[hisobot] ${d} kungi PDF ${to} ga yuborildi`);
    }
  } catch (e) {
    db.lastReportError = stamp() + ': ' + e.message; saveDb();
    reportRetryAt = Date.now() + 5 * 60000;   // 5 daqiqadan keyin qayta urinadi
    console.error('[hisobot] yuborilmadi: ' + e.message);
    if (reportFailSent !== localDay()) { reportFailSent = localDay(); notify(`${H()}: kunlik PDF hisobot emailga yuborilmadi. Sabab: ${e.message}. Server 5 daqiqada qayta urinadi.`); }
  } finally { reportBusy = false; }
}

/* ---------- Amallar jurnali: kim, qachon, nima qildi (MongoDB "audit" kolleksiyasi) ---------- */
function audit(s, text) {
  store.auditAdd({ at: Date.now(), login: s ? s.login : 'tizim', role: s ? s.role : '', text: String(text).slice(0, 300) });
}
const PAY_UZ = { naqd: 'Naqd', karta: 'Karta', click: 'Click', payme: 'Payme' };
const payText = p => p ? `${String(Math.round(+p.sum || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} so'm (${PAY_UZ[p.method] || p.method})` : '';
const STATUS_UZ = { waiting: 'Kutmoqda', called: 'Chaqirildi', done: 'Qabul qilindi', skipped: "O'tkazib yuborildi", cancelled: 'Bekor qilindi' };
const docsOf = st => st && st.doctors && st.doctors.length ? st.doctors : DEFAULT_DOCTORS;
const docName = (st, id) => (docsOf(st).find(d => d.id === id) || {}).name || "o'chirilgan shifokor";

// Navbatdagi o'zgarishlarni vazifaga qarab tekshiradi va jurnalga yozadi.
//  Registrator: navbat beradi, kutayotganni bekor qiladi, o'tkazib yuborilganni qaytaradi, kunni tozalaydi.
//  Shifokor: faqat o'z bemorlarini chaqiradi, qabulni tugatadi, o'tkazib yuboradi, o'z tanaffusi.
//  Admin: hammasi.
function reviewState(old, nw, s) {
  const logs = [], role = s.role, admin = role === 'admin';
  const own = id => admin || role === 'registrator' || (role === 'doctor' && (!s.doctorId || s.doctorId === id));
  const deny = m => ({ error: "Ruxsat yo'q: " + m });
  if (!old) return { logs };
  if (nw.day < old.day) return deny("eski kun ma'lumotini yuborib bo'lmaydi");
  const base = nw.day === old.day ? old : { tickets: [], counters: {}, calls: [], breaks: {} };   // yangi kun: hammasi noldan
  const oldMap = new Map((base.tickets || []).map(t => [t.id, t])), newIds = new Set(nw.tickets.map(t => t.id));
  const tag = t => `${t.number} (${t.name || ''}, ${docName(nw, t.doctorId)})`;
  const removed = (base.tickets || []).filter(t => !newIds.has(t.id));
  if (removed.length) {
    if (!admin && role !== 'registrator') return deny("shifokor navbatni o'chira olmaydi");
    logs.push(removed.length > 1 ? `Kun tozalandi: ${removed.length} ta navbat o'chirildi` : `Navbat o'chirildi: ${tag(removed[0])}`);
  }
  for (const t of nw.tickets) {
    const o = oldMap.get(t.id);
    if (!o) {
      if (!admin && role !== 'registrator') return deny('shifokor navbat bera olmaydi');
      if (!admin && t.status !== 'waiting') return deny("yangi navbat faqat «Kutmoqda» holatida bo'ladi");
      if (t.pay && (!PAY_UZ[t.pay.method] || !(+t.pay.sum >= 0))) return deny("to'lov ma'lumoti noto'g'ri");
      logs.push(`Navbat berildi: ${tag(t)}${t.priority ? ' [' + (['Oddiy', 'Imtiyozli', 'Shoshilinch'][t.priority] || '') + ']' : ''}${t.pay ? ', to\'landi: ' + payText(t.pay) : ''}`);
      continue;
    }
    if (JSON.stringify(o) === JSON.stringify(t)) continue;
    // Kassa: to'lovni faqat registrator va admin belgilaydi yoki bekor qiladi
    if (JSON.stringify(o.pay || null) !== JSON.stringify(t.pay || null)) {
      if (!admin && role !== 'registrator') return deny("to'lovni faqat registratura qabul qiladi");
      if (t.pay && (!PAY_UZ[t.pay.method] || !(+t.pay.sum >= 0))) return deny("to'lov ma'lumoti noto'g'ri");
      logs.push(t.pay ? `To'lov qabul qilindi: ${tag(t)}, ${payText(t.pay)}` : `To'lov bekor qilindi: ${tag(t)} (${payText(o.pay)})`);
      const a = Object.assign({}, o), b = Object.assign({}, t); delete a.pay; delete b.pay;
      if (JSON.stringify(a) === JSON.stringify(b)) continue;
    }
    if (!admin && ['number', 'name', 'phone', 'doctorId', 'priority'].some(k => String(o[k]) !== String(t[k]))) return deny("navbat ma'lumotini o'zgartirish");
    if (o.status === t.status) { if (!admin) return deny("navbat ma'lumotini o'zgartirish"); continue; }
    const tr = o.status + '>' + t.status;
    const ok = admin || (role === 'registrator' && ['waiting>cancelled', 'skipped>waiting'].includes(tr))
      || (role === 'doctor' && own(t.doctorId) && ['waiting>called', 'called>done', 'called>skipped'].includes(tr));
    if (!ok) return deny(`${t.number} ni «${STATUS_UZ[t.status] || t.status}» qilish (${docName(nw, t.doctorId)} bemori)`);
    logs.push(`${tr === 'skipped>waiting' ? 'Navbatga qaytarildi' : STATUS_UZ[t.status] || t.status}: ${tag(t)}`);
  }
  if (role === 'doctor') nw.counters = base.counters || {};      // talon raqamlarini faqat registratura beradi
  // Chaqiruvlar (tablo ovozi): shifokor faqat o'z bemorini chaqiradi
  const oldCalls = new Set((base.calls || []).map(c => c.id));
  for (const c of nw.calls || []) {
    if (oldCalls.has(c.id)) continue;
    if (!admin && !(role === 'doctor' && own(c.doctorId))) return deny('bemorni chaqirish faqat shifokorga mumkin');
    const t = nw.tickets.find(x => x.id === c.ticketId), o = t && oldMap.get(t.id);
    if (t && o && o.status === 'called' && t.status === 'called') logs.push(`Qayta chaqirildi: ${tag(t)}`);
  }
  // Tanaffus
  const ob = base.breaks || {}, nb = nw.breaks || {};
  for (const id of new Set([...Object.keys(ob), ...Object.keys(nb)])) {
    if (!!ob[id] === !!nb[id]) continue;
    if (!admin && !(role === 'doctor' && own(id)) && !(role === 'registrator' && !nb[id])) return deny("boshqa shifokorning tanaffusini o'zgartirish");
    logs.push(`${nb[id] ? 'Tanaffusga chiqdi' : 'Tanaffus tugadi'}: ${docName(nw, id)}`);
  }
  // Admin: shifokorlar ro'yxati va tablo xabari
  if (admin) {
    const od = new Map(docsOf(old).map(d => [d.id, d])), nd = new Map(docsOf(nw).map(d => [d.id, d]));
    nd.forEach((d, id) => {
      const o = od.get(id);
      if (!o) return logs.push(`Shifokor qo'shildi: ${d.name} (${d.dept}, ${d.room}${d.price ? ', ' + d.price + " so'm" : ''})`);
      const ch = [['name', 'ism'], ['dept', 'mutaxassislik'], ['room', 'xona'], ['prefix', 'harf'], ['price', 'narx']]
        .filter(([k]) => String(o[k] || '') !== String(d[k] || '')).map(([k, n]) => `${n}: ${o[k] || '—'} → ${d[k] || '—'}`);
      if (ch.length) logs.push(`Shifokor ma'lumoti o'zgardi: ${d.name} (${ch.join('; ')})`);
      else if (JSON.stringify(o) !== JSON.stringify(d)) logs.push(`Shifokor ma'lumoti o'zgardi: ${d.name}`);
    });
    od.forEach((d, id) => { if (!nd.has(id)) logs.push(`Shifokor o'chirildi: ${d.name}`); });
    if ((old.notice || '') !== (nw.notice || '')) logs.push(`Tablo xabari: «${nw.notice || "o'chirildi"}»`);
  }
  return { logs };
}

/* ---------- Kunlik zaxira (ixtiyoriy) ---------- */
// Asosiy zaxira MongoDB tomonida qilinadi (Atlas backup yoki mongodump). Qo'shimcha ravishda serverning o'zi
// har kuni JSON nusxa yozishi uchun .env da ZAXIRA_PAPKA ni bering (masalan: ZAXIRA_PAPKA=./zaxira). Berilmasa, diskka hech narsa yozilmaydi.
const BACKUP_DIR = process.env.ZAXIRA_PAPKA ? path.resolve(__dirname, process.env.ZAXIRA_PAPKA) : '';
async function dailyBackup() {
  if (!BACKUP_DIR) return;
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const f = path.join(BACKUP_DIR, `data-${localDay()}.json`);
    if (!fs.existsSync(f)) {
      fs.writeFileSync(f + '.tmp', JSON.stringify(await store.dump(db)));
      fs.renameSync(f + '.tmp', f);
      fs.readdirSync(BACKUP_DIR).filter(x => /^data-\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort().slice(0, -30)   // 30 kundan eskisi o'chadi
        .forEach(x => fs.rmSync(path.join(BACKUP_DIR, x), { force: true }));
      console.log('[zaxira] ' + f);
    }
  } catch (e) { console.error('[zaxira] olinmadi: ' + e.message); }
}
const backupInfo = () => {
  if (!BACKUP_DIR) return { count: 0, last: '' };
  try {
    const l = fs.readdirSync(BACKUP_DIR).filter(x => /^data-\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort();
    return { count: l.length, last: l.length ? l[l.length - 1].slice(5, 15) : '' };
  } catch (e) { return { count: 0, last: '' }; }
};

/* ---------- Bemor tashriflari (arxivdagi navbatlardan, telefon bo'yicha) ---------- */
async function visitsOf(digits) {
  const hist = await historyRange(localDay(-366), localDay()), out = [];
  Object.keys(hist).sort().reverse().forEach(day => {
    const h = hist[day];
    (h.tickets || []).forEach(t => {
      if (normPhone(t.phone) === digits) out.push({ day, number: t.number, name: t.name, doctor: (docsOf(h).find(d => d.id === t.doctorId) || {}).name || '', status: t.status, at: t.createdAt });
    });
  });
  return out.sort((a, b) => (b.at || 0) - (a.at || 0));
}

// Parolni taxmin qilishdan himoya: 5 marta xato kiritilsa, 1 daqiqa kutish kerak (MongoDB "login_fails")

// Navbat holati (bemor telefoni, bot va chek uchun)
function ticketInfo(id) {
  const st = db.state, t = st && st.tickets.find(x => x.id === id);
  if (!t) return null;
  const d = docsOf(st).find(x => x.id === t.doctorId) || {};
  const waiting = st.tickets.filter(x => x.doctorId === t.doctorId && x.status === 'waiting')
    .sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.createdAt - b.createdAt);
  const cur = st.tickets.find(x => x.doctorId === t.doctorId && x.status === 'called');
  const done = st.tickets.filter(x => x.doctorId === t.doctorId && x.status === 'done' && x.calledAt && x.doneAt);
  const avg = done.length ? Math.max(3, Math.round(done.reduce((a, x) => a + (x.doneAt - x.calledAt), 0) / done.length / 60000)) : 10;
  const ahead = t.status === 'waiting' ? waiting.findIndex(x => x.id === t.id) + (cur ? 1 : 0) : 0;
  return { t, d, st, ahead, minutes: ahead * avg, current: cur ? cur.number : '' };
}
// PDF chek: talon, bemor, shifokor, to'lov holati va navbatni kuzatish QR-kodi
function receiptPdf(id) {
  const i = ticketInfo(id);
  if (!i) return null;
  const base = lanUrl();
  let qr = null;
  try { if (base) qr = { matrix: qrMatrix(`${base}/?t=${encodeURIComponent(i.t.id)}`) }; } catch (e) { /* QR bo'lmasa ham chek chiqadi */ }
  return ticketReceipt({ ticket: i.t, doctor: i.d, hospital: Object.assign({ name: H() }, db.hospital), ahead: i.ahead, minutes: i.minutes, qr });
}
const SECURE_HEADERS = Object.assign({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'same-origin', 'Permissions-Policy': 'camera=(), geolocation=()' },
  /^https:/.test(PUBLIC_URL) ? { 'Strict-Transport-Security': 'max-age=15552000' } : {});
const server = http.createServer(async (req, res) => {
  for (const k in SECURE_HEADERS) res.setHeader(k, SECURE_HEADERS[k]);
  try {
    const url = req.url.split('?')[0];

    if (url === '/api/login' && req.method === 'POST') {
      const b = await readBody(req), ip = clientIp(req), f = await store.fails.get(ip);
      const lockMsg = () => ({ error: "Ko'p marta xato kiritildi. Biroz kuting.", wait: Math.ceil((f.until - Date.now()) / 1000) });
      if (f.until > Date.now()) return send(res, 429, lockMsg());
      // Login yoki foydalanuvchiga kiritilgan email bilan kirish mumkin
      const name = String(b.login || '').trim(), low = name.toLowerCase();
      const u = db.users.find(x => x.login === name) || (low.includes('@') && db.users.find(x => x.email && x.email.toLowerCase() === low));
      if (!u || !checkPass(u, b.pass)) {
        f.n++;
        const locked = f.n >= 5;
        if (locked) { f.n = 0; f.until = Date.now() + 60000; }
        await store.fails.set(ip, f);
        audit(null, `Muvaffaqiyatsiz kirish urinishi: «${name.slice(0, 40)}» (${ip})`); saveDb();
        if (locked) return send(res, 429, lockMsg());
        return send(res, 401, { error: `Login yoki parol noto'g'ri. Yana ${5 - f.n} marta urinish mumkin.` });
      }
      await store.fails.clear(ip);
      if (!String(u.pass).startsWith('scrypt$')) u.pass = hashPass(b.pass);
      if (unseal(u.lastPass || '') !== String(b.pass)) u.lastPass = seal(b.pass);   // joriy parol eslab qolinadi
      const token = crypto.randomBytes(24).toString('hex');
      const must = weakPass(b.pass, u.login);
      await store.sessions.create(tokenKey(token), Object.assign({ login: u.login, role: u.role, at: Date.now() }, must ? { mustChange: true } : {}));
      audit(u, must ? "Tizimga kirdi (oddiy parol: yangisini qo'yish so'raldi)" : 'Tizimga kirdi');
      await persist();
      return send(res, 200, { token, role: u.role, login: u.login, doctorId: u.role === 'doctor' ? (u.doctorId || '') : '', mustChange: must });
    }
    // Oddiy (standart) parol bilan kirgan foydalanuvchi o'ziga yangi parol qo'yadi
    if (url === '/api/me/password' && req.method === 'POST') {
      const t = tokenOf(req), ses = await sessionOf(req), u = ses && db.users.find(x => x.login === ses.login);
      if (!u) return send(res, 401, { error: 'Qayta kiring' });
      const b = await readBody(req), pass = String(b.password || '');
      if (pass.length < 6) return send(res, 400, { error: "Parol kamida 6 belgi bo'lsin" });
      if (weakPass(pass, u.login)) return send(res, 400, { error: "Bu parol juda oddiy (hamma biladi). Boshqa parol tanlang." });
      if (checkPass(u, pass)) return send(res, 400, { error: "Yangi parol eskisidan farq qilishi kerak" });
      u.pass = hashPass(pass); u.lastPass = seal(pass); u.changedAt = stamp();
      await store.sessions.removeByLogin(u.login, tokenKey(t));
      setTimeout(() => broadcast('sessions'), 50);   // o'sha foydalanuvchining ochiq ekranlari darhol kirish oynasiga qaytadi
      await store.sessions.clearMustChange(tokenKey(t));
      audit(u, "O'z parolini yangiladi");
      await persist();
      const sent = await notifyCreds(`${ROLE_NAMES[u.role] || u.role}${u.doctorId ? ' (' + docName(db.state, u.doctorId) + ')' : ''} parolini o'zgartirdi.`, u, pass);
      return send(res, 200, { ok: true, sent });
    }
    if (url === '/api/logout' && req.method === 'POST') {
      const t = tokenOf(req);
      if (t && await sessionOf(req)) { audit(await who(req), 'Tizimdan chiqdi'); await store.sessions.remove(tokenKey(t)); saveDb(); }
      return send(res, 200, { ok: true });
    }
    if (url === '/api/state' && req.method === 'GET') {
      const me = await who(req);
      return send(res, 200, { state: me ? db.state : publicState(db.state), version: db.version, me });
    }
    if (url === '/api/state' && req.method === 'PUT') {
      const s = await who(req);
      if (!s) return send(res, 401, { error: 'Kirish kerak' });
      const b = await readBody(req);
      if (!b.state || !Array.isArray(b.state.tickets) || b.state.public) return send(res, 400, { error: "Noto'g'ri ma'lumot" });
      // Boshqa kompyuter oldinroq yozgan bo'lsa, uning o'zgarishi ustidan yozilmaydi:
      // mijoz yangi ma'lumotni oladi va o'z amalini uning ustiga qayta qo'llaydi
      if (db.state && b.base !== db.version) return send(res, 409, { error: "Ma'lumot yangilangan", state: db.state, version: db.version });
      if (s.role !== 'admin' && db.state) { b.state.doctors = db.state.doctors; b.state.notice = db.state.notice; } // faqat admin o'zgartiradi
      // Har bir o'zgarish vazifaga qarab tekshiriladi: ruxsatsizi rad etiladi, mijoz serverdagi to'g'ri holatni oladi
      const rv = reviewState(db.state, b.state, s);
      if (rv.error) { audit(s, 'Rad etildi: ' + rv.error); saveDb(); return send(res, 403, { error: rv.error, state: db.state, version: db.version }); }
      rv.logs.forEach(l => audit(s, l));
      db.state = b.state; db.version++; archive(db.state); await persist();
      setTimeout(bot.watch, 0);   // Telegram orqali navbat olganlarga eslatma
      broadcast(db.version);
      return send(res, 200, { version: db.version });
    }
    /* ----- Foydalanuvchilar: login, email, telefon, parol (faqat admin ko'radi va o'zgartiradi) ----- */
    if (url === '/api/users' && req.method === 'GET') {
      if (!isAdmin(await who(req))) return send(res, 403, { error: "Faqat admin uchun" });
      return send(res, 200, { users: db.users.map(u => ({ login: u.login, role: u.role, roleName: ROLE_NAMES[u.role] || u.role, email: u.email, phone: fmtPhone(u.phone),
        doctorId: u.doctorId || '', doctorName: u.role === 'doctor' ? (u.doctorId ? docName(db.state, u.doctorId) : 'Hamma shifokorlar') : '', changedAt: u.changedAt || '' })) });
    }
    // Yangi foydalanuvchi (masalan, har bir shifokorga alohida login)
    if (url === '/api/users' && req.method === 'POST') {
      const s = await who(req);
      if (!isAdmin(s)) return send(res, 403, { error: "Faqat admin uchun" });
      const b = await readBody(req), login = str(b.login, 40), pass = String(b.password || ''), email = str(b.email, 120), phone = b.phone ? normPhone(b.phone) : '';
      if (!/^[\p{L}\p{N}_.\-']{5,30}$/u.test(login)) return send(res, 400, { error: "Login kamida 5 belgi bo'lsin va faqat harf, raqam, _ . - dan iborat bo'lsin (bo'shliqsiz)" });
      if (db.users.some(x => x.login.toLowerCase() === login.toLowerCase())) return send(res, 400, { error: `"${login}" logini band. Boshqasini tanlang.` });
      if (!ROLE_NAMES[b.role]) return send(res, 400, { error: 'Vazifani tanlang' });
      if (pass.length < 6) return send(res, 400, { error: "Parol kamida 6 belgi bo'lsin" });
      if (weakPass(pass, login)) return send(res, 400, { error: "Bu parol juda oddiy (hamma biladi). Boshqa parol tanlang." });
      if (email && !isEmail(email)) return send(res, 400, { error: "Email noto'g'ri. Masalan: ism@gmail.com" });
      if (b.phone && !phone) return send(res, 400, { error: "Telefon noto'g'ri. Masalan: +998 90 123 45 67" });
      const u = { login, role: b.role, doctorId: b.role === 'doctor' ? str(b.doctorId, 60) : '', pass: hashPass(pass), lastPass: seal(pass), email, phone: phone || '', changedAt: stamp() };
      db.users.push(u);
      audit(s, `Yangi foydalanuvchi: ${login} (${ROLE_NAMES[u.role]}${u.doctorId ? ', ' + docName(db.state, u.doctorId) : ''})`);
      await persist();
      const sent = await notifyCreds(`yangi foydalanuvchi qo'shildi: ${ROLE_NAMES[u.role]}${u.doctorId ? ' (' + docName(db.state, u.doctorId) + ')' : ''}.`, u, pass);
      return send(res, 200, { ok: true, sent });
    }
    const um = url.match(/^\/api\/users\/([^/]{1,40})$/);
    if (um && req.method === 'DELETE') {
      const s = await who(req);
      if (!isAdmin(s)) return send(res, 403, { error: "Faqat admin uchun" });
      const u = db.users.find(x => x.login === decodeURIComponent(um[1]));
      if (!u) return send(res, 404, { error: 'Foydalanuvchi topilmadi' });
      if (u.login === s.login) return send(res, 400, { error: "O'zingizni o'chira olmaysiz" });
      if (u.role === 'admin' && db.users.filter(x => x.role === 'admin').length <= 1) return send(res, 400, { error: 'Kamida bitta admin qolishi kerak' });
      db.users = db.users.filter(x => x !== u);
      await store.sessions.removeByLogin(u.login);
      setTimeout(() => broadcast('sessions'), 50);   // o'sha foydalanuvchining ochiq ekranlari darhol kirish oynasiga qaytadi
      audit(s, `Foydalanuvchi o'chirildi: ${u.login} (${ROLE_NAMES[u.role]})`);
      await persist();
      return send(res, 200, { ok: true });
    }
    if (um && req.method === 'PUT') {
      const s = await who(req);
      if (!isAdmin(s)) return send(res, 403, { error: "Faqat admin uchun" });
      const u = db.users.find(x => x.login === decodeURIComponent(um[1]));
      if (!u) return send(res, 404, { error: 'Foydalanuvchi topilmadi' });
      const b = await readBody(req), email = str(b.email, 120), pass = b.password ? String(b.password) : '';
      const newLogin = b.login == null ? u.login : str(b.login, 40);
      // Login: kamida 5 belgi, harf, raqam va _ . - belgilari (masalan: eldor, jahongir_reg)
      if (!/^[\p{L}\p{N}_.\-']{5,30}$/u.test(newLogin)) return send(res, 400, { error: "Login kamida 5 belgi bo'lsin va faqat harf, raqam, _ . - dan iborat bo'lsin (bo'shliqsiz)" });
      if (newLogin.toLowerCase() !== u.login.toLowerCase() && db.users.some(x => x.login.toLowerCase() === newLogin.toLowerCase()))
        return send(res, 400, { error: `"${newLogin}" logini band. Boshqasini tanlang.` });
      const phone = b.phone ? normPhone(b.phone) : '';
      if (email && !isEmail(email)) return send(res, 400, { error: "Email noto'g'ri. Masalan: ism@gmail.com" });
      if (b.phone && !phone) return send(res, 400, { error: "Telefon noto'g'ri. Masalan: +998 90 123 45 67" });
      if (pass && pass.length < 6) return send(res, 400, { error: "Parol kamida 6 belgi bo'lsin" });
      if (pass && weakPass(pass, b.login || u.login)) return send(res, 400, { error: "Bu parol juda oddiy (hamma biladi). Boshqa parol tanlang." });
      if (b.role != null && !ROLE_NAMES[b.role]) return send(res, 400, { error: 'Vazifani tanlang' });
      if (b.role && b.role !== 'admin' && u.role === 'admin' && db.users.filter(x => x.role === 'admin').length <= 1) return send(res, 400, { error: 'Kamida bitta admin qolishi kerak' });
      const what = [], oldLogin = u.login;
      if (b.role && b.role !== u.role) { what.push('vazifasi'); u.role = b.role; }
      const newDoc = u.role === 'doctor' ? str(b.doctorId == null ? u.doctorId : b.doctorId, 60) : '';
      if (newDoc !== (u.doctorId || '')) { what.push('shifokori'); u.doctorId = newDoc; }
      if (newLogin !== oldLogin) {
        what.push('logini ("' + oldLogin + '" -> "' + newLogin + '")');
        u.login = newLogin;
        await store.sessions.rename(oldLogin, newLogin);   // kirgan joyidan chiqib ketmaydi
      }
      if (pass) what.push('paroli');
      if (email !== u.email) what.push('emaili');
      u.email = email; u.phone = phone || '';
      if (pass) {
        u.pass = hashPass(pass);
        u.lastPass = seal(pass);
        // Shu foydalanuvchining boshqa kompyuterlardagi sessiyalari yopiladi (adminning hozirgi sessiyasi qoladi)
        await store.sessions.removeByLogin(u.login, tokenKey(tokenOf(req)));
        setTimeout(() => broadcast('sessions'), 50);   // o'sha foydalanuvchining ochiq ekranlari darhol kirish oynasiga qaytadi
      }
      if (what.length) { u.changedAt = stamp(); audit(s, `Foydalanuvchi o'zgartirildi: ${u.login} (${what.join(', ').replace(/ \(.*\)/, '')})`); }
      await persist();
      broadcast('hospital');   // admin telefoni o'zgargan bo'lsa, hamma ekranda yangilanadi
      let sent = [];
      if (what.length) {
        // Telegram'ga yangi ma'lumotlar to'liq yuboriladi (admin so'roviga ko'ra parol ham)
        sent = await notifyCreds(`${ROLE_NAMES[u.role] || u.role}${u.doctorId ? ' (' + docName(db.state, u.doctorId) + ')' : ''} ma'lumotlari o'zgartirildi.`, u, pass || unseal(u.lastPass || ''));
      }
      return send(res, 200, { ok: true, sent });
    }
    /* ----- Shifoxona ma'lumotlari: hamma ko'radi (nosozlik uchun admin telefoni ham), faqat admin o'zgartiradi ----- */
    if (url === '/api/hospital') {
      if (req.method === 'PUT') {
        if (!isAdmin(await who(req))) return send(res, 403, { error: "Ma'lumotni faqat admin kirita oladi" });
        const body = await readBody(req), b = body.hospital || {}, num = v => v === '' || v == null ? '' : Math.round(+v);
        const h = { name: str(b.name, 80) || 'Markaziy shifoxona', address: str(b.address, 200), phone: b.phone ? fmtPhone(normPhone(b.phone)) : '',
          floors: num(b.floors), rooms: num(b.rooms), doctors: num(b.doctors), hours: str(b.hours, 80), about: str(b.about, 600) };
        if (b.phone && !normPhone(b.phone)) return send(res, 400, { error: "Telefon noto'g'ri. Masalan: +998 71 123 45 67" });
        for (const [k, max, nm] of [['floors', 200, 'Qavatlar'], ['rooms', 20000, 'Xonalar'], ['doctors', 20000, 'Shifokorlar']])
          if (h[k] !== '' && !(h[k] >= 0 && h[k] <= max)) return send(res, 400, { error: `${nm} sonini to'g'ri kiriting` });
        // Admin telefoni (nosozlik bo'lsa hammaga ko'rinadi): faqat admin o'zgartiradi
        if (body.adminPhone != null) {
          const ap = body.adminPhone ? normPhone(body.adminPhone) : '';
          if (body.adminPhone && !ap) return send(res, 400, { error: "Admin telefoni noto'g'ri. Masalan: +998 94 123 45 67" });
          const au = adminUser();
          if (au.login && (au.phone || '') !== ap) { au.phone = ap; au.changedAt = stamp(); }
        }
        db.hospital = h; audit(await who(req), "Shifoxona ma'lumotlari o'zgartirildi"); await persist(); broadcast('hospital');
      } else if (req.method !== 'GET') return send(res, 405, { error: 'Ruxsat etilmagan' });
      return send(res, 200, { hospital: db.hospital, adminPhone: fmtPhone(adminUser().phone), lanUrl: lanUrl() });
    }
    /* ----- Bemor talondagi QR-kod orqali o'z navbatini telefonda kuzatadi (kirishsiz, ism va telefonsiz) ----- */
    const tc = url.match(/^\/api\/ticket\/([a-z0-9-]{6,40})\/chek$/);
    if (tc && req.method === 'GET') {
      const pdf = receiptPdf(tc[1]);
      if (!pdf) return send(res, 404, { error: "Talon topilmadi yoki kun yakunlangan" });
      const num = (ticketInfo(tc[1]).t.number || 'talon').replace(/[^A-Za-z0-9-]/g, '');
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="chek-${num}.pdf"`, 'Cache-Control': 'no-store' });
      return res.end(pdf);
    }
    const tk = url.match(/^\/api\/ticket\/([a-z0-9-]{6,40})$/);
    if (tk && req.method === 'GET') {
      const st = db.state, t = st && st.tickets.find(x => x.id === tk[1]);
      if (!t) return send(res, 404, { error: "Talon topilmadi yoki kun yakunlangan" });
      const d = docsOf(st).find(x => x.id === t.doctorId) || {};
      const waiting = st.tickets.filter(x => x.doctorId === t.doctorId && x.status === 'waiting')
        .sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.createdAt - b.createdAt);
      const cur = st.tickets.find(x => x.doctorId === t.doctorId && x.status === 'called');
      const done = st.tickets.filter(x => x.doctorId === t.doctorId && x.status === 'done' && x.calledAt && x.doneAt);
      const avg = done.length ? Math.max(3, Math.round(done.reduce((a, x) => a + (x.doneAt - x.calledAt), 0) / done.length / 60000)) : 10;
      const ahead = t.status === 'waiting' ? waiting.findIndex(x => x.id === t.id) + (cur ? 1 : 0) : 0;
      return send(res, 200, { number: t.number, status: t.status, doctor: d.name || '', dept: d.dept || '', room: d.room || '',
        ahead, minutes: ahead * avg, current: cur ? cur.number : '', onBreak: !!(st.breaks || {})[t.doctorId], hospital: H(), time: stamp().slice(11) });
    }
    /* ----- Registratura uchun: telefon bo'yicha doimiy bemorni topish ----- */
    if (url === '/api/patients/lookup' && req.method === 'GET') {
      const s = await who(req);
      if (!s) return send(res, 401, { error: 'Kirish kerak' });
      const dg = normPhone(new URL(req.url, 'http://x').searchParams.get('phone'));
      if (!dg) return send(res, 400, { error: "Telefon noto'g'ri" });
      const p = db.patients.find(x => normPhone(x.phone) === dg), v = await visitsOf(dg);
      return send(res, 200, { patient: p ? { name: p.name, birth: p.birth, gender: p.gender } : null, lastName: v.length ? v[0].name : '',
        visits: v.length, last: v.length ? { day: v[0].day, doctor: v[0].doctor } : null });
    }
    // Bemorning tashriflar tarixi (admin va shifokor)
    if (url === '/api/patients/visits' && req.method === 'GET') {
      const s = await who(req);
      if (!s || (s.role !== 'admin' && s.role !== 'doctor')) return send(res, 403, { error: "Faqat admin va shifokorlar uchun" });
      const dg = normPhone(new URL(req.url, 'http://x').searchParams.get('phone'));
      if (!dg) return send(res, 400, { error: "Telefon noto'g'ri" });
      return send(res, 200, { visits: (await visitsOf(dg)).slice(0, 200) });
    }
    /* ----- Bemorlar bazasi: admin kiritadi, admin va shifokorlar ko'radi ----- */
    const pm = url.match(/^\/api\/patients(?:\/([a-z0-9-]{1,40}))?$/);
    if (pm) {
      const s = await who(req);
      if (!s || (s.role !== 'admin' && s.role !== 'doctor')) return send(res, 403, { error: "Bemorlar ma'lumoti faqat admin va shifokorlar uchun" });
      if (req.method === 'GET' && !pm[1]) return send(res, 200, { patients: db.patients });
      if (!isAdmin(s)) return send(res, 403, { error: "Ma'lumotni faqat admin kirita oladi" });
      if (req.method === 'DELETE' && pm[1]) {
        const del = db.patients.find(p => p.id === pm[1]);
        db.patients = db.patients.filter(p => p.id !== pm[1]);
        if (del) audit(s, `Bemor bazadan o'chirildi: ${del.name}`);
      } else if ((req.method === 'POST' && !pm[1]) || (req.method === 'PUT' && pm[1])) {
        const b = (await readBody(req)).patient || {}, phone = normPhone(b.phone);
        const p = { name: str(b.name, 100).replace(/\s+/g, ' '), phone: fmtPhone(phone), birth: /^\d{4}-\d{2}-\d{2}$/.test(b.birth) ? b.birth : '',
          gender: ['Erkak', 'Ayol'].includes(b.gender) ? b.gender : '', address: str(b.address, 200), note: str(b.note, 500) };
        if (p.name.split(' ').length < 2) return send(res, 400, { error: "Ism va familiyani to'liq yozing" });
        if (b.phone && !phone) return send(res, 400, { error: "Telefon noto'g'ri. Masalan: +998 90 123 45 67" });
        if (pm[1]) {
          const old = db.patients.find(x => x.id === pm[1]);
          if (!old) return send(res, 404, { error: 'Bemor topilmadi' });
          Object.assign(old, p, { updatedAt: Date.now() });
          audit(s, `Bemor ma'lumoti o'zgartirildi: ${p.name}`);
        } else {
          db.patients.push(Object.assign({ id: Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex'), createdAt: Date.now() }, p));
          audit(s, `Bemor bazaga qo'shildi: ${p.name}${p.phone ? ', ' + p.phone : ''}`);
        }
      } else return send(res, 405, { error: 'Ruxsat etilmagan' });
      await persist(); broadcast('patients');
      return send(res, 200, { patients: db.patients });
    }
    /* ----- Amallar jurnali (faqat admin) ----- */
    if (url === '/api/audit' && req.method === 'GET') {
      if (!isAdmin(await who(req))) return send(res, 403, { error: "Faqat admin uchun" });
      const qp = new URL(req.url, 'http://x').searchParams, day = qp.get('day') || localDay(), q = (qp.get('q') || '').toLowerCase(), lg = qp.get('login') || '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return send(res, 400, { error: "Sana noto'g'ri" });
      const start = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) - UZ_OFFSET;   // Toshkent vaqti bilan kun boshi
      const list = (await store.auditFind({ from: start, to: start + 864e5, login: lg, q, limit: 2000 }))
        .map(e => ({ time: stamp(e.at).slice(11), login: e.login, role: ROLE_NAMES[e.role] || '', text: e.text }));
      return send(res, 200, { entries: list, logins: await store.auditLogins() });
    }
    /* ----- Statistika (faqat admin): kunlar bo'yicha va har bir shifokor bo'yicha ----- */
    if (url === '/api/stats' && req.method === 'GET') {
      if (!isAdmin(await who(req))) return send(res, 403, { error: "Faqat admin uchun" });
      const qp = new URL(req.url, 'http://x').searchParams, re = /^\d{4}-\d{2}-\d{2}$/;
      let from = re.test(qp.get('from') || '') ? qp.get('from') : localDay(-6), to = re.test(qp.get('to') || '') ? qp.get('to') : localDay();
      if (from > to) [from, to] = [to, from];
      const hist = await historyRange(from, to), days = [], docs = new Map(), avg = a => a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length / 60000) : null;
      const tot = { total: 0, done: 0, lost: 0, waits: [], visits: [], money: 0, methods: {} };
      Object.keys(hist).sort().forEach(day => {
        const h = hist[day], dl = docsOf(h), row = { day, total: 0, done: 0, lost: 0 };
        (h.tickets || []).forEach(t => {
          const d = dl.find(x => x.id === t.doctorId) || { id: t.doctorId, name: "o'chirilgan shifokor", dept: '' };
          const k = d.name + '|' + (d.dept || '');
          const ds = docs.get(k) || docs.set(k, { name: d.name, dept: d.dept || '', total: 0, done: 0, lost: 0, waits: [], visits: [], money: 0 }).get(k);
          const lost = t.status === 'cancelled' || t.status === 'skipped';
          row.total++; ds.total++; tot.total++;
          if (t.status === 'done') { row.done++; ds.done++; tot.done++; }
          if (t.pay && +t.pay.sum > 0) { ds.money += +t.pay.sum; tot.money += +t.pay.sum; row.money = (row.money || 0) + +t.pay.sum; tot.methods[t.pay.method] = (tot.methods[t.pay.method] || 0) + +t.pay.sum; }
          if (lost) { row.lost++; ds.lost++; tot.lost++; }
          if (t.calledAt && t.createdAt && t.calledAt >= t.createdAt) { ds.waits.push(t.calledAt - t.createdAt); tot.waits.push(t.calledAt - t.createdAt); }
          if (t.doneAt && t.calledAt && t.doneAt >= t.calledAt) { ds.visits.push(t.doneAt - t.calledAt); tot.visits.push(t.doneAt - t.calledAt); }
        });
        days.push(row);
      });
      return send(res, 200, { from, to, days,
        total: { total: tot.total, done: tot.done, lost: tot.lost, wait: avg(tot.waits), visit: avg(tot.visits), money: tot.money, methods: tot.methods },
        doctors: [...docs.values()].sort((a, b) => b.total - a.total).map(d => ({ name: d.name, dept: d.dept, total: d.total, done: d.done, lost: d.lost, wait: avg(d.waits), visit: avg(d.visits), money: d.money })) });
    }
    /* ----- Zaxira nusxani yuklab olish (faqat admin) ----- */
    if (url === '/api/backup' && req.method === 'GET') {
      const s = await who(req);
      if (!isAdmin(s)) return send(res, 403, { error: "Faqat admin uchun" });
      audit(s, 'Zaxira nusxa yuklab olindi'); saveDb();
      const data = JSON.stringify(await store.dump(db));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="shifoxona-zaxira-${localDay()}.json"`, 'Cache-Control': 'no-store' });
      return res.end(data);
    }
    /* ----- Xabarnoma va hisobot sozlamalari (faqat admin). Parol va tokenlar brauzerga qaytarilmaydi. ----- */
    if (url === '/api/settings') {
      if (!isAdmin(await who(req))) return send(res, 403, { error: "Faqat admin uchun" });
      const st = db.settings;
      if (req.method === 'PUT') {
        const b = (await readBody(req)).settings || {};
        const m = b.mail || {}, t = b.telegram || {};
        if (m.user && !isEmail(m.user)) return send(res, 400, { error: "Gmail manzili noto'g'ri" });
        st.mail.user = str(m.user, 120); if (m.pass) st.mail.pass = String(m.pass).replace(/\s+/g, '');   // App password bo'shliqsiz
        const y = b.yandex || {};
        if (y.key) st.yandex.key = String(y.key).trim().replace(/^Api-Key\s+/i, '');
        if (['zamira', 'yulduz', 'nigora'].includes(y.voice)) st.yandex.voice = y.voice;
        if (+y.speed >= 0.6 && +y.speed <= 1.4) st.yandex.speed = +y.speed;
        st.yandex.folder = str(y.folder, 40);
        if (t.token) {
          // BotFather xabari to'liq nusxalangan bo'lsa ham, undan faqat token ajratib olinadi
          const tok = String(t.token).match(/\d{5,}:[A-Za-z0-9_-]{30,}/);
          if (!tok) return send(res, 400, { error: "Bot token noto'g'ri. U shunday ko'rinishda bo'ladi: 7123456789:AAH4kX... (BotFather beradi)" });
          st.telegram.token = tok[0];
        }
        st.telegram.chatId = str(t.chatId, 30);
        if (t.passMode != null && PASS_MODES[t.passMode] != null) st.telegram.passMode = t.passMode;
        if (t.booking != null && !!t.booking !== !!st.telegram.booking) { st.telegram.booking = !!t.booking; audit(await who(req), `Telegram orqali navbat olish ${st.telegram.booking ? 'yoqildi' : "o'chirildi"}`); }
        audit(await who(req), 'Xabarnoma sozlamalari saqlandi');
        await persist();
      } else if (req.method !== 'GET') return send(res, 405, { error: 'Ruxsat etilmagan' });
      return send(res, 200, { settings: {
        mail: { user: st.mail.user || '', hasPass: !!st.mail.pass },
        telegram: { chatId: st.telegram.chatId || '', hasToken: !!st.telegram.token, passMode: passMode(), booking: !!st.telegram.booking, botError: bot.status().error },
        yandex: { hasKey: !!st.yandex.key, voice: st.yandex.voice || 'zamira', speed: st.yandex.speed || 0.9, folder: st.yandex.folder || '' },
        reportTo: adminUser().email || st.mail.user || '', lastReport: db.lastReport || '', lastReportAt: db.lastReportAt || '', lastReportError: db.lastReportError || '', backup: backupInfo()
      } });
    }
    if (url === '/api/settings/test' && req.method === 'POST') {
      if (!isAdmin(await who(req))) return send(res, 403, { error: "Faqat admin uchun" });
      const b = await readBody(req), st = db.settings;
      try {
        if (b.kind === 'telegram') { await xabar.sendTelegram(st.telegram, H() + ': Telegram xabarnomasi ishlayapti. ' + stamp()); return send(res, 200, { message: 'Telegram xabar yuborildi' }); }
        if (b.kind === 'chatid' && st.telegram.booking && bot.lastStart()) { const r = bot.lastStart(); st.telegram.chatId = r.chatId; saveDb(); return send(res, 200, { message: 'Chat ID topildi: ' + r.chatId + (r.name ? ' (' + r.name + ')' : ''), chatId: r.chatId }); }
        if (b.kind === 'chatid' && st.telegram.booking) return send(res, 400, { error: "Telegram'da botingizga /start deb yozing, keyin qayta bosing" });
        if (b.kind === 'chatid') { const r = await xabar.telegramChatId(st.telegram.token); st.telegram.chatId = r.chatId; saveDb(); return send(res, 200, { message: 'Chat ID topildi: ' + r.chatId + (r.name ? ' (' + r.name + ')' : ''), chatId: r.chatId }); }
        if (b.kind === 'report') {
          const day = /^\d{4}-\d{2}-\d{2}$/.test(b.day || '') && b.day <= localDay() ? b.day : localDay();
          const to = await sendReport(day, false);
          audit(await who(req), `PDF hisobot emailga yuborildi (qo'lda): ${day} → ${to}`); saveDb();
          return send(res, 200, { message: `${day.split('-').reverse().join('.')} kungi hisobot ${to} ga yuborildi (${stamp().slice(11)})` });
        }
        return send(res, 400, { error: "Noma'lum sinov" });
      } catch (e) { return send(res, 502, { error: e.message }); }
    }
    // PDF hisobotni brauzerdan yuklab olish (admin)
    if (url === '/api/report' && req.method === 'GET') {
      if (!isAdmin(await who(req))) return send(res, 403, { error: "Faqat admin uchun" });
      const day = new URL(req.url, 'http://x').searchParams.get('day') || localDay();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return send(res, 400, { error: "Sana noto'g'ri" });
      const pdf = await reportPdf(day);
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="bemorlar-${day}.pdf"`, 'Cache-Control': 'no-store' });
      return res.end(pdf);
    }
    // Yozib olingan o'zbekcha ovozlar ro'yxati (tablo ham o'qiydi)
    if (url === '/api/clips' && req.method === 'GET') return send(res, 200, { clips: clipList(), azure: !!AZURE_KEY, yandex: !!db.settings.yandex.key });
    // Yandex ovozi bilan avtomatik yaratish (faqat admin): yangi shifokor qo'shilganda yoki tugma bosilganda
    if (url === '/api/clips/auto' && req.method === 'POST') {
      if (!isAdmin(await who(req))) return send(res, 403, { error: "Faqat admin uchun" });
      if (!db.settings.yandex.key) return send(res, 400, { error: "Avval Admin → «Yandex ovozi» bo'limida API kalitni kiriting" });
      const b = await readBody(req), made = [], errors = [];
      for (const it of (Array.isArray(b.items) ? b.items : []).slice(0, 60)) {
        if (!/^[a-z0-9-]{1,60}$/.test(it.key || '') || !str(it.text, 200)) continue;
        if (!b.overwrite && clipIndex[it.key]) continue;
        try { clipIndex[it.key] = await store.clips.put(it.key, await xabar.yandexWav(db.settings.yandex, str(it.text, 200))); made.push(it.key); }
        catch (e) { errors.push(e.message); if (/kalit|ruxsat|sozlanmagan|ulanib/.test(e.message)) break; }   // kalit xato bo'lsa, qolganini urinmaydi
      }
      if (made.length) { broadcast('clips'); audit(await who(req), `Yandex ovozida ${made.length} ta chaqiruv ovozi yaratildi`); saveDb(); }
      return send(res, 200, { made: made.length, errors: [...new Set(errors)], clips: clipList() });
    }
    // Yandex ovozini sinab eshitish (faqat admin)
    if (url === '/api/yandex/sample' && req.method === 'POST') {
      if (!isAdmin(await who(req))) return send(res, 403, { error: "Faqat admin uchun" });
      try {
        const wav = await xabar.yandexWav(db.settings.yandex, str((await readBody(req)).text, 200) || "Navbat raqami: Te, bir yuz o'n besh. Bir yuz birinchi xonaga marhamat qiling.");
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' });
        return res.end(wav);
      } catch (e) { return send(res, 502, { error: e.message }); }
    }
    const cm = url.match(/^\/api\/clips\/([a-z0-9-]{1,60})$/);
    if (cm) {
      if (req.method === 'GET') {
        const wav = clipIndex[cm[1]] && await store.clips.get(cm[1]);
        if (!wav) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'public, max-age=31536000' });   // manzilda ?v=versiya bor
        return res.end(wav);
      }
      const s = await who(req);
      if (!s || s.role !== 'admin') return send(res, 403, { error: "Faqat admin ovoz yoza oladi" });
      if (req.method === 'PUT') {
        const b = await readBody(req), buf = Buffer.from(String(b.data || ''), 'base64');
        if (buf.length < 100 || buf.length > 3e6 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE')
          return send(res, 400, { error: "Ovoz fayli noto'g'ri" });
        clipIndex[cm[1]] = await store.clips.put(cm[1], buf);
        audit(s, `Chaqiruv ovozi yozildi: ${cm[1]}`);
      } else if (req.method === 'DELETE') { await store.clips.remove(cm[1]); delete clipIndex[cm[1]]; audit(s, `Chaqiruv ovozi o'chirildi: ${cm[1]}`); }
      else return send(res, 405, { error: 'Ruxsat etilmagan' });
      saveDb();
      broadcast('clips');
      return send(res, 200, { clips: clipList() });
    }
    // Microsoft Azure'ning o'zbekcha ovozi (kalit berilgan bo'lsa). Ibora bir marta olinadi, keyin MongoDB ("tts") dan beriladi.
    if (url === '/api/tts' && req.method === 'GET') {
      if (!AZURE_KEY) return send(res, 404, { error: "O'zbekcha ovoz xizmati sozlanmagan" });
      const text = (new URL(req.url, 'http://x').searchParams.get('text') || '').trim();
      if (!text || text.length > 200) return send(res, 400, { error: "Matn noto'g'ri" });
      const ttsKey = crypto.createHash('sha1').update(AZURE_VOICE + '|' + text).digest('hex');
      const play = buf => { res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'public, max-age=86400' }); res.end(buf); };
      const cached = await store.tts.get(ttsKey);
      if (cached) return play(cached);
      let answered = false;    // javob ikki marta yuborilib, server qulab tushmasligi uchun
      const fail = msg => { if (!answered) { answered = true; send(res, 502, { error: msg }); } };
      const xml = text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
      const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="uz-UZ"><voice name="${AZURE_VOICE}"><prosody rate="-8%">${xml}</prosody></voice></speak>`;
      const g = https.request({
        host: AZURE_REGION + '.tts.speech.microsoft.com', path: '/cognitiveservices/v1', method: 'POST',
        headers: { 'Ocp-Apim-Subscription-Key': AZURE_KEY, 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
          'User-Agent': 'shifoxona-navbat', 'Content-Length': Buffer.byteLength(ssml) }
      }, r => {
        const parts = [];
        r.on('data', d => parts.push(d));
        r.on('error', () => fail('Ovoz xizmati javob bermadi'));
        r.on('end', () => {
          const buf = Buffer.concat(parts);
          if (r.statusCode !== 200 || !/audio/.test(r.headers['content-type'] || '') || !buf.length) {
            if (r.statusCode === 401) console.error('Azure kaliti yoki hudud (AZURE_TTS_REGION) noto\'g\'ri');
            return fail('Ovoz xizmati javob bermadi');
          }
          if (answered) return;
          answered = true;
          store.tts.put(ttsKey, buf).catch(() => { /* kesh yozilmasa ham ovoz beriladi */ });
          play(buf);
        });
      });
      g.on('error', () => fail("Internetga ulanib bo'lmadi"));
      g.setTimeout(8000, () => g.destroy(new Error('timeout')));
      g.end(ssml);
      return;
    }
    // Monitoring uchun: server va MongoDB ishlayaptimi
    if (url === '/api/health') {
      try { await store.ping(); return send(res, 200, { ok: true, db: 'ok', version: db.version }); }
      catch (e) { return send(res, 503, { ok: false, db: 'xato' }); }
    }
    if (url === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });   // nginx buferlamasin
      res.write('retry: 2000\n\n'); clients.add(res); req.on('close', () => clients.delete(res));
      return;
    }
    if (url === '/favicon.ico') { res.writeHead(204); return res.end(); }
    const f = url === '/' ? 'index.html' : url.slice(1);
    if (!Object.prototype.hasOwnProperty.call(FILES, f)) { res.writeHead(404); return res.end('Topilmadi'); }
    fs.readFile(path.join(__dirname, f), (e, d) => {
      if (e) { res.writeHead(500); return res.end('Xato'); }
      res.writeHead(200, { 'Content-Type': FILES[f], 'Cache-Control': 'no-cache' }); res.end(d);
    });
  } catch (e) {
    // Kutilmagan xato butun serverni to'xtatib qo'ymasligi kerak
    if (e && e.status) return send(res, e.status, { error: e.message });
    // MongoDB bilan aloqa uzilgan bo'lsa, tushunarli xabar
    if (await store.ping().then(() => false, () => true)) return send(res, 503, { error: "Ma'lumotlar bazasi javob bermayapti. Birozdan keyin qayta urinib ko'ring." });
    console.error(e);
    send(res, 500, { error: 'Server xatosi' });
  }
});

// Ishga tushirish: avval MongoDB ga ulanib, ma'lumot yuklanadi, keyin server so'rovlarni qabul qiladi
async function start() {
  try { await loadDb(); await loadClips(); }
  catch (e) {
    if (e.fatal) { console.error(e.message); process.exit(1); }
    console.error(`MongoDB ga ulanib bo'lmadi (${baza.URI}, baza: ${baza.DB_NAME}): ${e.message}`);
    console.error("MongoDB ishlayotganini va .env faylidagi MONGODB_URI to'g'riligini tekshiring.");
    process.exit(1);
  }
  pruneHistory();
  archive(db.state);
  // Telegram bot orqali oldindan navbat olish (Admin -> Xabarnoma -> Telegram bot bo'limida yoqiladi)
  bot = require('./bot')({ db, xabar, saveDb, broadcast, archive, audit, docsOf, localDay, normPhone, fmtPhone, stamp, H, receiptPdf });
  setInterval(tgCleanup, 30000);
  setTimeout(tgCleanup, 6000);
  setInterval(reportTick, 30000);
  setTimeout(reportTick, 5000);
  setTimeout(dailyBackup, 8000);
  setInterval(dailyBackup, 3600000);
  await persist().catch(e => console.error(e.message));
  server.listen(PORT, HOST, onListen);
}
// To'xtatilganda (Ctrl + C) oxirgi o'zgarishlar MongoDB ga yozib bo'linadi
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  try { if (store) await Promise.race([store.close(), new Promise(r => setTimeout(r, 5000))]); } catch (e) { /* baribir chiqiladi */ }
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

function onListen() {
  console.log('Navbat tizimi ishga tushdi: ' + (PUBLIC_URL || 'http://localhost:' + PORT) + ` (MongoDB: ${baza.DB_NAME}${PROD ? ', production' : ''})`);
  const def = { admin: 'admin123', registrator: 'reg123', shifokor: 'doc123' };
  if (db.users.some(u => def[u.login] && checkPass(u, def[u.login])))
    console.warn("Diqqat: standart parollar o'zgartirilmagan. Admin -> \"Foydalanuvchilar\" bo'limida almashtiring.");
  const mail = db.settings.mail;
  console.log('Kunlik PDF hisobot: ' + (mail.user && mail.pass ? 'har kuni 00:00 dan keyin ' + (adminUser().email || mail.user) + ' ga yuboriladi' : "Gmail sozlanmagan (Admin -> Xabarnoma va hisobot)"));
  console.log('Chaqiruv ovozi: ' + Object.keys(clipList()).length + ' ta yozib olingan ovoz' + (AZURE_KEY ? ', Azure (' + AZURE_VOICE + ') yoqilgan' : ''));
}
start();

// Ulanish uzilib qolmasligi uchun (proksi, Wi-Fi) har 25 soniyada bo'sh signal yuboriladi
setInterval(() => clients.forEach(c => c.write(': ping\n\n')), 25000);